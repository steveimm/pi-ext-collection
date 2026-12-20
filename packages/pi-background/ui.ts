import { getSelectListTheme, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Container, matchesKey, replaceControlCharacters, SelectList, stripTerminalSequences, Text, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { BackgroundEvent, BackgroundManager } from "./manager.js";

const ARROWS: Record<string, string> = { up: "↑", down: "↓" };
const EVENT_ICONS: Record<string, ["success" | "error", string]> = {
	completed: ["success", "✓"], matched: ["success", "✓"], failed: ["error", "✗"], check_failed: ["error", "✗"],
};
const plainText = (value: string) => stripTerminalSequences(value).split("\n").map(replaceControlCharacters).join("\n");

const isBlank = (line: string) => stripTerminalSequences(line).trim() === "";

/** Output lines behind a dim │ bar that ends in ╰, like pi-better-ui's tool rows. Blank lines at either end are dropped. */
export class Barred implements Component {
	private readonly inner: Component;
	private readonly pad: number;
	private readonly theme: Theme;

	constructor(inner: Component, pad: number, theme: Theme) {
		this.inner = inner;
		this.pad = pad;
		this.theme = theme;
	}

	render(width: number): string[] {
		const lines = this.inner.render(Math.max(1, width - this.pad - 2));
		let start = 0;
		let end = lines.length;
		while (start < end && isBlank(lines[start]!)) start++;
		while (end > start && isBlank(lines[end - 1]!)) end--;
		const indent = " ".repeat(this.pad);
		return lines.slice(start, end).map((line, index) => `${indent}${this.theme.fg("dim", index === end - start - 1 ? "╰" : "│")} ${line}`);
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

/** One line per background update, like pi-subagent's results. Expanded, each shows its error or output. */
export function renderUpdates(events: BackgroundEvent[], expanded: boolean, pad: number, theme: Theme): Container {
	const box = new Container();
	for (const event of events) {
		const [color, glyph] = EVENT_ICONS[event.event] ?? ["accent", "●"];
		const name = plainText(event.label || event.command || event.instruction || event.id).replace(/\s+/g, " ");
		const exit = event.exit_code === null ? "" : ` · exit ${event.exit_code}`;
		const status = theme.fg("dim", `${event.event.replace("_", " ")}${exit}`);
		box.addChild(new Text(`${theme.fg(color, glyph)} ${event.kind === "process" ? "Background process" : "Watcher"} ${theme.bold(name)} ${status}`, pad, 0));
		const body = event.error ?? event.output.trimEnd();
		if (expanded && body) box.addChild(new Barred(new Text(theme.fg("toolOutput", plainText(body)), 0, 0), pad, theme));
	}
	return box;
}

export function activeTasks(manager: BackgroundManager) {
	return [
		...manager.listProcesses().filter(job => job.status === "running").map(job => ({ ...job, kind: "process" as const })),
		...manager.listWatchers().map(watcher => ({ ...watcher, kind: "watcher" as const })),
	];
}

export function counts(tasks: ReturnType<typeof activeTasks>): string {
	const processes = tasks.filter(task => task.kind === "process").length;
	const watchers = tasks.length - processes;
	return `${processes} background ${processes === 1 ? "process" : "processes"}, ${watchers} ${watchers === 1 ? "watcher" : "watchers"}`;
}

/** Draws dialog lines inside a rounded border, like the other extensions' dialogs. */
function frame(lines: readonly string[], width: number, theme: Theme): string[] {
	const inner = Math.max(1, width - 4);
	const border = (text: string) => theme.fg("border", text);
	return [
		border(`╭${"─".repeat(Math.max(0, width - 2))}╮`),
		...lines.map(line => `${border("│")} ${truncateToWidth(line, inner, "…", true)} ${border("│")}`),
		border(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
	];
}

export async function showBackgroundTasks(manager: BackgroundManager, ctx: ExtensionContext): Promise<void> {
	if (ctx.mode !== "tui") {
		ctx.ui.notify("/bg requires TUI mode.", "error");
		return;
	}
	await ctx.ui.custom<void>((tui, theme, keys, done) => {
		let tasks: ReturnType<typeof activeTasks> = [];
		let detail: (typeof tasks)[number] | undefined;
		let detailOffset = 0;
		let detailHeight = 1;
		let list: SelectList;
		let busy = false;
		let disposed = false;
		let message = "";
		const title = new Text("", 0, 0);
		const hint = new Text("", 0, 0);
		const feedback = new Text("", 0, 0);
		const detailBody = new Text("", 0, 0);
		const keyHint = (key: string, action: string) => theme.style(key, { fg: "text", bold: true }) + theme.fg("dim", ` ${action}`);
		const plain = (value: unknown) => stripTerminalSequences(String(value)).split("\n").map(replaceControlCharacters).join("\n");

		function detailText(task: NonNullable<typeof detail>): string {
			let fields: [string, unknown][];
			let output: string;
			if (task.kind === "process") {
				const job = manager.readProcess(task.id);
				fields = [
					["Status", job.status], ["Command", job.command], ["Directory", job.cwd],
					["Started", job.started_at], ["Finished", job.finished_at], ["Exit code", job.exit_code],
					["Error", job.error], ["Log", job.log_path],
				];
				output = job.output;
			} else {
				const watcher = manager.listWatchers().find(watcher => watcher.id === task.id);
				const latest = watcher ?? task;
				fields = [
					["Status", watcher ? "active" : "inactive"], ["Mode", latest.mode],
					["Interval", `${latest.interval_seconds}s`], ["Command", latest.command],
					["Instruction", latest.instruction], ["Directory", latest.cwd],
					["Last check", latest.last_check], ["Last exit code", latest.last_exit_code],
					["Error", latest.last_error], ["Log", latest.log_path],
				];
				output = latest.output;
			}
			fields.push(["ID", task.id]);
			return fields.filter(([, value]) => value !== undefined && value !== null)
				.map(([label, value]) => theme.fg("muted", `${label}: `) + plain(value)).join("\n")
				+ `\n\n${theme.bold("Recent output")}\n${output ? plain(output) : "(no output)"}`;
		}

		async function stop(id: string) {
			const task = tasks.find(task => task.id === id);
			if (!task || busy) return;
			busy = true;
			message = "Stopping...";
			refresh();
			try {
				if (task.kind === "process") await manager.stopProcess(task.id);
				else await manager.deleteWatcher(task.id);
				message = task.kind === "process" ? "Process stopped." : "Watcher stopped.";
			} catch (error) {
				message = error instanceof Error ? error.message : String(error);
			} finally {
				busy = false;
				if (!disposed) refresh();
			}
		}

		function refresh() {
			const selected = list?.getSelectedItem()?.value;
			tasks = activeTasks(manager);
			if (detail) detail = tasks.find(task => task.id === detail?.id) ?? detail;
			const heading = detail ? `${detail.kind === "process" ? "Process" : "Watcher"}: ${detail.label || detail.id}` : counts(tasks);
			title.setText(theme.fg("accent", theme.bold(replaceControlCharacters(plain(heading)))));
			list = new SelectList(tasks.map(task => {
				const name = task.label || task.command || (task.kind === "watcher" ? task.instruction : "") || task.id;
				const kind = task.kind === "process" ? "Process" : `Watcher (${task.mode})`;
				return { value: task.id, label: `${kind}: ${name.replace(/\s+/g, " ")}` };
			}), 8, getSelectListTheme());
			list.setSelectedIndex(Math.max(0, tasks.findIndex(task => task.id === selected)));
			list.onSelect = item => {
				detail = tasks.find(task => task.id === item.value);
				detailOffset = 0;
				message = "";
				refresh();
			};
			const actions = [];
			if (!busy && (detail || tasks.length)) {
				const arrows = (action: "tui.select.up" | "tui.select.down") => keys.getKeys(action).map(key => ARROWS[key] ?? key);
				const navigation = [...arrows("tui.select.up"), ...arrows("tui.select.down")].join("/");
				actions.push(keyHint(navigation, detail ? "scroll" : "select"));
				if (!detail) actions.push(keyHint(keys.getKeys("tui.select.confirm").join("/"), "details"));
				if (!detail || tasks.some(task => task.id === detail?.id)) actions.push(keyHint("x", "stop"));
			}
			actions.push(keyHint("esc", detail ? "back" : "close"));
			hint.setText(actions.join(" · "));
			feedback.setText(message);
			tui.requestRender();
		}

		refresh();
		const unsubscribe = manager.subscribe(refresh);
		return {
			capturesViewportInput: true,
			render(width: number) {
				const inner = Math.max(1, width - 4);
				const heading = title.render(inner);
				const hints = hint.render(inner);
				const messages = message ? feedback.render(inner) : [];
				let body: readonly string[];
				if (detail) {
					detailBody.setText(detailText(detail));
					const lines = detailBody.render(inner);
					// Leave room for the border, the divider, and Pi's status row.
					detailHeight = Math.max(1, Math.min(20, tui.terminal.rows - heading.length - hints.length - messages.length - 9));
					detailOffset = Math.max(0, Math.min(detailOffset, lines.length - detailHeight));
					body = lines.slice(detailOffset, detailOffset + detailHeight);
					if (lines.length > detailHeight) body = [...body, theme.fg("dim", `${detailOffset + 1}-${detailOffset + body.length}/${lines.length}`)];
				} else {
					body = tasks.length ? list.render(inner) : new Text("No active background tasks.", 0, 0).render(inner);
				}
				return frame([...heading, ...body, theme.fg("dim", "─".repeat(inner)), ...messages, ...hints], width, theme);
			},
			handleInput(data: string) {
				if (matchesKey(data, "escape")) {
					if (!detail) done();
					else { detail = undefined; message = ""; refresh(); }
				} else if (!busy && matchesKey(data, "x")) {
					const id = detail?.id ?? list.getSelectedItem()?.value;
					if (id) void stop(id);
				} else if (detail) {
					if (keys.matches(data, "tui.select.up")) detailOffset--;
					else if (keys.matches(data, "tui.select.down")) detailOffset++;
					else if (keys.matches(data, "tui.select.pageUp")) detailOffset -= detailHeight;
					else if (keys.matches(data, "tui.select.pageDown")) detailOffset += detailHeight;
				} else if (!busy) list.handleInput(data);
				tui.requestRender();
			},
			invalidate() { title.invalidate(); list.invalidate(); hint.invalidate(); feedback.invalidate(); detailBody.invalidate(); },
			dispose() { disposed = true; unsubscribe(); },
		};
	});
}
