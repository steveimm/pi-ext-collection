import { createHash, randomUUID } from "node:crypto";
import {
	accessSync, appendFileSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync,
	realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { BashOperations } from "@earendil-works/pi-coding-agent";

const MAX_TAIL_BYTES = 16 * 1024;
const MAX_LOG_BYTES = 10 * 1024 * 1024;

export interface CommandOptions {
	command: string;
	cwd: string;
	label?: string;
	instruction?: string;
	timeoutSeconds?: number;
}

export type WatchOptions =
	| (CommandOptions & { mode: "until_success" | "on_change"; intervalSeconds: number })
	| {
		mode: "interval";
		intervalSeconds: number;
		instruction: string;
		cwd: string;
		label?: string;
		command?: never;
		timeoutSeconds?: never;
	};

interface OutputLog {
	path: string;
	bytes: number;
	truncated: boolean;
	tail: Buffer;
}

interface ProcessJob {
	id: string;
	toolCallId: string | undefined;
	options: CommandOptions;
	status: "running" | "completed" | "failed" | "stopped";
	exitCode: number | null;
	error: string | undefined;
	startedAt: string;
	finishedAt: string | undefined;
	log: OutputLog;
	controller: AbortController;
	done: Promise<void>;
	background: boolean;
	onData: ((data: Buffer) => void) | undefined;
	onBackground: (() => void) | undefined;
	executionError: unknown;
}

export interface ForegroundProcess {
	id: string;
	completed: Promise<{ exitCode: number | null }>;
	backgrounded: Promise<void>;
	cancel(): void;
}

interface Watcher {
	id: string;
	options: WatchOptions;
	operations: BashOperations;
	log: OutputLog;
	controller: AbortController | undefined;
	timer: ReturnType<typeof setTimeout> | undefined;
	done: Promise<void>;
	lastCheck: string | undefined;
	lastExitCode: number | null;
	lastError: string | undefined;
	lastOutput: string;
	previous: string | undefined;
	previousError: string | undefined;
}

export interface BackgroundEvent {
	id: string;
	kind: "process" | "watcher";
	event: string;
	mode?: WatchOptions["mode"] | undefined;
	active?: boolean;
	command: string | undefined;
	cwd: string;
	label: string | undefined;
	instruction: string | undefined;
	exit_code: number | null;
	error: string | undefined;
	output: string;
	log_path: string;
}

export interface NotificationTarget {
	isIdle(): boolean;
	send(events: BackgroundEvent[]): void;
}

export function expandHome(path: string): string {
	if (path === "~") return homedir();
	if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
	return path;
}

export function resolveDirectory(path: string | undefined, cwd: string): string {
	const target = realpathSync(resolve(cwd, expandHome(path ?? cwd)));
	if (!statSync(target).isDirectory()) throw new Error(`Not a directory: ${target}`);
	accessSync(target, constants.R_OK | constants.X_OK);
	return target;
}

function appendOutput(log: OutputLog, data: Buffer): void {
	const remaining = MAX_LOG_BYTES - log.bytes;
	if (remaining > 0) {
		const written = data.subarray(0, remaining);
		appendFileSync(log.path, written);
		log.bytes += written.length;
	}
	if (data.length > remaining) log.truncated = true;
	log.tail = Buffer.concat([log.tail, data]).subarray(-MAX_TAIL_BYTES);
}

function errorMessage(error: unknown, timeout?: number): string {
	const message = error instanceof Error ? error.message : String(error);
	return message.startsWith("timeout:") ? `Timed out after ${timeout} seconds.` : message;
}

function processInfo(job: ProcessJob) {
	return {
		id: job.id, command: job.options.command, cwd: job.options.cwd, label: job.options.label,
		status: job.status, background: job.background, exit_code: job.exitCode, error: job.error,
		started_at: job.startedAt, finished_at: job.finishedAt, log_path: job.log.path, log_truncated: job.log.truncated,
	};
}

export class BackgroundManager {
	private processes = new Map<string, ProcessJob>();
	private watchers = new Map<string, Watcher>();
	private pending = new Map<string, BackgroundEvent>();
	private target: NotificationTarget | undefined;
	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	private listeners?: Set<() => void>;
	logDirectory: string;

	constructor(logDirectory: string) {
		this.logDirectory = logDirectory;
	}

	subscribe(listener: () => void): () => void {
		(this.listeners ??= new Set()).add(listener);
		return () => { this.listeners?.delete(listener); };
	}

	private changed(): void {
		for (const listener of this.listeners ?? []) listener();
	}

	relocateLogs(directory: string): string | undefined {
		const previous = this.logDirectory;
		if (directory === previous) return;
		let copied = false;
		if (existsSync(previous)) {
			if (existsSync(directory)) throw new Error(`Log directory already exists: ${directory}`);
			mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
			try {
				renameSync(previous, directory);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
				const staging = mkdtempSync(join(dirname(directory), ".bg-"));
				try {
					cpSync(previous, staging, { recursive: true, force: false, errorOnExist: true });
					renameSync(staging, directory);
					copied = true;
				} catch (copyError) {
					rmSync(staging, { recursive: true, force: true });
					throw copyError;
				}
			}
		}
		this.logDirectory = directory;
		for (const job of [...this.processes.values(), ...this.watchers.values()]) {
			job.log.path = join(directory, basename(job.log.path));
		}
		for (const event of this.pending.values()) event.log_path = join(directory, basename(event.log_path));
		if (copied) {
			try {
				rmSync(previous, { recursive: true });
			} catch {
				return `Logs moved to ${directory}, but the old copy could not be removed from ${previous}.`;
			}
		}
	}

	attach(target: NotificationTarget): void {
		this.target = target;
		this.requestDelivery();
	}

	detach(): void {
		this.target = undefined;
		clearTimeout(this.flushTimer);
		this.flushTimer = undefined;
	}

	requestDelivery(): void {
		if (this.disposed || !this.target || this.flushTimer || this.pending.size === 0) return;
		this.flushTimer = setTimeout(() => {
			this.flushTimer = undefined;
			if (!this.target?.isIdle()) return;
			const events = [...this.pending.values()].slice(0, 8).map(event => {
				if (event.kind !== "watcher") return event;
				const watcher = this.watchers.get(event.id);
				return { ...event, mode: watcher?.options.mode ?? event.mode, active: watcher !== undefined };
			});
			this.target.send(events);
			for (const event of events) this.pending.delete(event.id);
			if (this.pending.size > 0) this.requestDelivery();
		}, 25);
		this.flushTimer.unref();
	}

	private queue(event: BackgroundEvent): void {
		if (this.disposed) return;
		this.pending.set(event.id, event);
		this.changed();
		this.requestDelivery();
	}

	private createLog(id: string): OutputLog {
		if (this.disposed) throw new Error("This background session has ended.");
		mkdirSync(this.logDirectory, { recursive: true, mode: 0o700 });
		const path = join(this.logDirectory, `${id}.log`);
		writeFileSync(path, "", { flag: "wx", mode: 0o600 });
		return { path, bytes: 0, truncated: false, tail: Buffer.alloc(0) };
	}

	start(options: CommandOptions, operations: BashOperations) {
		return processInfo(this.createProcess(options, operations));
	}

	startForeground(options: CommandOptions, operations: BashOperations, onData: (data: Buffer) => void, toolCallId: string): ForegroundProcess {
		let onBackground!: () => void;
		const backgrounded = new Promise<void>(resolve => { onBackground = resolve; });
		const job = this.createProcess(options, operations, { onData, onBackground, toolCallId });
		return {
			id: job.id,
			backgrounded,
			cancel: () => {
				// Backgrounding takes effect before the caller's abort listener is removed.
				if (!job.background) this.cancelProcess(job);
			},
			completed: job.done.then(() => {
				if (job.executionError !== undefined) throw job.executionError;
				if (job.status === "stopped") throw new Error("aborted");
				return { exitCode: job.exitCode };
			}),
		};
	}

	private latestForeground(): ProcessJob | undefined {
		return [...this.processes.values()].reverse().find(job => job.status === "running" && !job.background);
	}

	foregroundToolCallId(): string | undefined {
		return this.latestForeground()?.toolCallId;
	}

	backgroundLatest(): string | undefined {
		const job = this.latestForeground();
		if (!job) return undefined;
		job.background = true;
		job.onData = undefined;
		job.onBackground?.();
		job.onBackground = undefined;
		this.changed();
		return job.id;
	}

	forgetForeground(id: string): void {
		const job = this.processes.get(id);
		if (!job || job.background || job.status === "running") return;
		this.processes.delete(id);
		rmSync(job.log.path, { force: true });
	}

	private createProcess(options: CommandOptions, operations: BashOperations,
		foreground?: { onData: (data: Buffer) => void; onBackground: () => void; toolCallId: string }): ProcessJob {
		if (!options.command.trim()) throw new Error("Provide a non-empty command.");
		const id = `process-${randomUUID()}`;
		const job: ProcessJob = {
			id, toolCallId: foreground?.toolCallId, options, status: "running", exitCode: null, error: undefined,
			startedAt: new Date().toISOString(), finishedAt: undefined, log: this.createLog(id),
			controller: new AbortController(), done: Promise.resolve(),
			background: foreground === undefined, onData: foreground?.onData,
			onBackground: foreground?.onBackground, executionError: undefined,
		};
		this.processes.set(id, job);
		job.done = this.runProcess(job, operations);
		this.changed();
		return job;
	}

	private async runProcess(job: ProcessJob, operations: BashOperations): Promise<void> {
		try {
			const result = await operations.exec(job.options.command, job.options.cwd, {
				signal: job.controller.signal,
				...(job.options.timeoutSeconds === undefined ? {} : { timeout: job.options.timeoutSeconds }),
				onData: data => {
					try {
						appendOutput(job.log, data);
						job.onData?.(data);
					} catch (error) {
						job.error = `Cannot write the log: ${errorMessage(error)}`;
						job.controller.abort();
					}
				},
			});
			job.exitCode = result.exitCode;
			if (job.status !== "stopped") job.status = result.exitCode === 0 ? "completed" : "failed";
		} catch (error) {
			job.executionError = error;
			if (job.status !== "stopped") {
				job.status = "failed";
				job.error ??= errorMessage(error, job.options.timeoutSeconds);
			}
		} finally {
			job.finishedAt = new Date().toISOString();
			if (!job.background) this.changed();
			if (job.background && job.status !== "stopped") {
				this.queue({
					id: job.id, kind: "process", event: job.status, command: job.options.command, cwd: job.options.cwd,
					label: job.options.label, instruction: job.options.instruction, exit_code: job.exitCode,
					error: job.error, output: job.log.tail.toString("utf8").slice(-2000), log_path: job.log.path,
				});
			}
		}
	}

	listProcesses() {
		return [...this.processes.values()].filter(job => job.background).map(processInfo);
	}

	readProcess(id: string) {
		const job = this.processes.get(id);
		if (!job) throw new Error(`Unknown background process: ${id}`);
		return {
			...processInfo(job), output: job.log.tail.toString("utf8"),
			output_truncated: job.log.truncated || job.log.bytes > job.log.tail.length,
		};
	}

	/** Waits until the process finishes, `seconds` pass, or `signal` aborts, then reads it. */
	async waitProcess(id: string, seconds: number, signal?: AbortSignal) {
		const job = this.processes.get(id);
		if (!job) throw new Error(`Unknown background process: ${id}`);
		if (job.status === "running" && !signal?.aborted) {
			let timer: NodeJS.Timeout | undefined;
			let onAbort: (() => void) | undefined;
			await Promise.race([
				job.done,
				new Promise<void>(resolve => { timer = setTimeout(resolve, seconds * 1000); }),
				new Promise<void>(resolve => {
					onAbort = () => resolve();
					signal?.addEventListener("abort", onAbort, { once: true });
				}),
			]).finally(() => {
				clearTimeout(timer);
				if (onAbort) signal?.removeEventListener("abort", onAbort);
			});
		}
		return this.readProcess(id);
	}

	async stopProcess(id: string) {
		const job = this.processes.get(id);
		if (!job) throw new Error(`Unknown background process: ${id}`);
		this.cancelProcess(job);
		await job.done;
		this.pending.delete(id);
		return processInfo(job);
	}

	private cancelProcess(job: ProcessJob): void {
		if (job.status === "running") {
			job.status = "stopped";
			job.controller.abort();
			this.changed();
		}
	}

	watch(options: WatchOptions, operations: BashOperations) {
		if (options.mode === "interval") {
			if (!options.instruction.trim()) throw new Error("Provide an instruction for the reminder.");
		} else if (!options.command.trim()) {
			throw new Error("Provide a non-empty check command.");
		}
		const id = `watch-${randomUUID()}`;
		const watcher: Watcher = {
			id, options, operations, log: this.createLog(id), controller: undefined, timer: undefined,
			done: Promise.resolve(), lastCheck: undefined, lastExitCode: null, lastError: undefined,
			lastOutput: "", previous: undefined, previousError: undefined,
		};
		this.watchers.set(id, watcher);
		if (options.mode === "interval") this.schedule(watcher);
		else watcher.done = this.check(watcher);
		this.changed();
		return {
			id, command: options.command, cwd: options.cwd, mode: options.mode,
			interval_seconds: options.intervalSeconds, instruction: options.instruction,
		};
	}

	private schedule(watcher: Watcher): void {
		if (this.disposed || !this.watchers.has(watcher.id)) return;
		watcher.timer = setTimeout(() => { watcher.done = this.check(watcher); }, watcher.options.intervalSeconds * 1000);
		watcher.timer.unref();
	}

	private notifyWatcher(watcher: Watcher, event: string): void {
		this.queue({
			id: watcher.id, kind: "watcher", event, mode: watcher.options.mode,
			command: watcher.options.command, cwd: watcher.options.cwd,
			label: watcher.options.label, instruction: watcher.options.instruction, exit_code: watcher.lastExitCode,
			error: watcher.lastError, output: watcher.lastOutput.slice(-2000), log_path: watcher.log.path,
		});
	}

	private async check(watcher: Watcher): Promise<void> {
		if (this.disposed || !this.watchers.has(watcher.id)) return;
		const options = watcher.options;
		if (options.mode === "interval") {
			watcher.lastCheck = new Date().toISOString();
			watcher.lastError = undefined;
			try {
				appendOutput(watcher.log, Buffer.from(`\n[${watcher.lastCheck}] Reminder\n`));
			} catch (error) {
				watcher.lastError = `Cannot write the log: ${errorMessage(error)}`;
			}
			this.notifyWatcher(watcher, "reminder");
			this.schedule(watcher);
			return;
		}
		const controller = new AbortController();
		watcher.controller = controller;
		const hash = createHash("sha256");
		let output = Buffer.alloc(0);
		let failure: string | undefined;
		let exitCode: number | null = null;
		const timeout = options.timeoutSeconds ?? 10;
		try {
			appendOutput(watcher.log, Buffer.from(`\n[${new Date().toISOString()}] Checking\n`));
			const result = await watcher.operations.exec(options.command, options.cwd, {
				signal: controller.signal, timeout,
				onData: data => {
					hash.update(data);
					output = Buffer.concat([output, data]).subarray(-MAX_TAIL_BYTES);
					try {
						appendOutput(watcher.log, data);
					} catch (error) {
						failure = `Cannot write the log: ${errorMessage(error)}`;
						controller.abort();
					}
				},
			});
			exitCode = result.exitCode;
			if (exitCode === 126 || exitCode === 127) failure = `Check command could not run (exit ${exitCode}).`;
		} catch (error) {
			failure ??= errorMessage(error, timeout);
		}
		if (this.disposed || !this.watchers.has(watcher.id)) return;
		watcher.lastCheck = new Date().toISOString();
		watcher.lastExitCode = exitCode;
		watcher.lastError = failure;
		watcher.lastOutput = output.toString("utf8");
		watcher.controller = undefined;
		const signature = `${exitCode}:${failure ?? ""}:${hash.digest("hex")}`;
		let event: string | undefined;
		if (failure) {
			if (failure !== watcher.previousError) event = "check_failed";
		} else if (options.mode === "until_success") {
			if (exitCode === 0) {
				event = "matched";
				this.watchers.delete(watcher.id);
			}
		} else {
			if (watcher.previous !== undefined && watcher.previous !== signature) event = "changed";
		}
		watcher.previous = signature;
		watcher.previousError = failure;
		if (event) this.notifyWatcher(watcher, event);
		this.schedule(watcher);
	}

	listWatchers() {
		return [...this.watchers.values()].map(watcher => ({
			id: watcher.id, command: watcher.options.command, cwd: watcher.options.cwd, label: watcher.options.label,
			mode: watcher.options.mode, interval_seconds: watcher.options.intervalSeconds, instruction: watcher.options.instruction,
			last_check: watcher.lastCheck, last_exit_code: watcher.lastExitCode, last_error: watcher.lastError,
			output: watcher.lastOutput.slice(-2000), log_path: watcher.log.path, log_truncated: watcher.log.truncated,
		}));
	}

	async deleteWatcher(id: string): Promise<void> {
		const watcher = this.watchers.get(id);
		if (!watcher) throw new Error(`Unknown watcher: ${id}`);
		this.watchers.delete(id);
		this.pending.delete(id);
		clearTimeout(watcher.timer);
		watcher.controller?.abort();
		this.changed();
		await watcher.done;
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		this.detach();
		this.pending.clear();
		await Promise.all([
			...[...this.processes.keys()].map(id => this.stopProcess(id)),
			...[...this.watchers.keys()].map(id => this.deleteWatcher(id)),
		]);
	}
}
