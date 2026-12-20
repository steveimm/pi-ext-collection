import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
	createAgentSession, createCodemodeExtension, createMcpExtension, createToolSearchExtension, DefaultResourceLoader, getAgentDir,
	SessionManager, SettingsManager,
	type AgentSession, type AgentSessionEvent, type ExtensionAPI, type ExtensionContext, type ExtensionUIContext, type InlineExtension,
	type ModelRuntime, type SessionEntry, type ToolDefinition, type ToolRenderers,
} from "@earendil-works/pi-coding-agent";

export type Status = "queued" | "running" | "completed" | "failed" | "stopped";
/** Tool renderers and definitions from the user's extensions, such as pi-better-ui's tool rows. */
export type Renderers = {
	resolve(name: string, base: () => ToolRenderers | undefined): ToolRenderers | undefined;
	definition(name: string): ToolDefinition | undefined;
};
export type Message = AgentSession["messages"][number];

export type ToolPartial = { content: { type: string; text?: string }[]; details?: unknown };

export interface Subagent {
	id: string;
	title: string;
	task: string;
	status: Status;
	startedAt?: number;
	finishedAt?: number;
	error?: string;
	answer?: string;
	session?: AgentSession | undefined;
	streaming?: Message | undefined;
	/** Tool calls that are executing, with their latest partial result. */
	running?: Map<string, ToolPartial | undefined>;
	saved?: readonly Message[];
	stoppedByAgent?: boolean;
	controller: AbortController;
}

const MAX_RUNNING = 4;
// Nesting is one level, and a background job could wake a subagent after it finished.
const EXCLUDED_TOOLS = new Set(["subagent", "bg_process", "bg_watch"]);
// The CLI loads these as built-in extensions. SDK sessions only get them when asked.
const BUILTIN_EXTENSIONS: InlineExtension[] = [
	{ name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true },
	{ name: "tool-search", factory: createToolSearchExtension(), replaceable: true, builtin: true },
	{ name: "mcp", factory: createMcpExtension(), replaceable: true, builtin: true },
];

// pi-permissions reads this to show its classifier which messages came from the user.
const REGISTRY_KEY = Symbol.for("@steveimm/pi-subagent/sessions");
type Registry = Map<string, { title: string; parentBranch: () => readonly SessionEntry[] }>;
const shared = globalThis as typeof globalThis & { [REGISTRY_KEY]?: Registry };
const registry = shared[REGISTRY_KEY] ??= new Map();

export const messagesOf = (agent: Subagent): readonly Message[] => agent.session?.messages ?? agent.saved ?? [];

export function lastAssistant(messages: readonly Message[]) {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "assistant") return message;
	}
	return undefined;
}

export function statusOf(messages: readonly Message[]): Status {
	const stopReason = lastAssistant(messages)?.stopReason;
	return stopReason === "aborted" ? "stopped" : stopReason === "error" ? "failed" : "completed";
}

export const textOf = (message: Message | undefined) => message?.role === "assistant"
	? message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n").trim() : "";

// A run can end on a tool call, for example when the user rejects it. That result explains the ending.
function endingOf(messages: readonly Message[]): string {
	const last = messages.at(-1);
	if (last?.role !== "toolResult") return "";
	const text = last.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").trim();
	return `It stopped after its ${last.toolName} call returned: ${text}`;
}

function childUi(ui: ExtensionUIContext, title: string): ExtensionUIContext {
	const label = (text: string) => `Subagent "${title}"\n${text}`;
	const ignore = () => {};
	return {
		select: (text, options, opts) => ui.select(label(text), options, opts),
		confirm: (text, message, opts) => ui.confirm(label(text), message, opts),
		input: (text, placeholder, opts) => ui.input(label(text), placeholder, opts),
		editor: (text, prefill) => ui.editor(label(text), prefill),
		notify: (message, type) => ui.notify(`Subagent "${title}": ${message}`, type),
		get theme() {
			return ui.theme;
		},
		getAllThemes: () => ui.getAllThemes(),
		getTheme: name => ui.getTheme(name),
		getToolsExpanded: () => ui.getToolsExpanded(),
		onTerminalInput: () => ignore,
		setStatus: ignore,
		setWorkingMessage: ignore,
		setWorkingVisible: ignore,
		setWorkingIndicator: ignore,
		setHiddenThinkingLabel: ignore,
		setWidget: ignore,
		setFooter: ignore,
		setHeader: ignore,
		setTitle: ignore,
		custom: async () => undefined as never,
		pasteToEditor: ignore,
		setEditorText: ignore,
		getEditorText: () => "",
		addAutocompleteProvider: ignore,
		setEditorComponent: ignore,
		getEditorComponent: () => undefined,
		setTheme: () => ({ success: false, error: "Subagents cannot change the theme." }),
		setToolsExpanded: ignore,
	};
}

export class SubagentManager {
	readonly agents = new Map<string, Subagent>();
	renderers: Renderers | undefined;
	private renderersLoad: Promise<void> | undefined;
	private disposed = false;

	constructor(
		private readonly pi: ExtensionAPI,
		private readonly ctx: ExtensionContext,
		private readonly selfDirectory: string,
		private readonly onChange: () => void,
		private readonly onFinish: (agent: Subagent) => void,
	) {}

	/** Saved subagent sessions live in a folder named after the parent session, which /resume does not list. */
	get directory(): string | undefined {
		const sessions = this.ctx.sessionManager;
		return sessions.getSessionFile() ? join(sessions.getSessionDir(), sessions.getSessionId()) : undefined;
	}

	start(title: string, task: string): Subagent {
		if (!this.ctx.model) throw new Error("Select a model before starting a subagent.");
		const agent: Subagent = { id: randomUUID(), title, task, status: "queued", controller: new AbortController() };
		this.agents.set(agent.id, agent);
		void this.loadRenderers();
		this.pump();
		this.onChange();
		return agent;
	}

	/** Loads the user's extensions once, without a session, so transcripts draw tool calls like the main chat. */
	loadRenderers(): Promise<void> {
		return this.renderersLoad ??= this.loadResources().then(loader => {
			const extensions = loader.getExtensions().extensions;
			const resolvers = extensions.flatMap(ext => ext.toolRenderers ?? []);
			this.renderers = {
				// Same order as Pi's own lookup: each resolver can wrap what the later ones and the tool return.
				resolve: (name, base) => {
					const step = (index: number): ToolRenderers | undefined => index < resolvers.length ? resolvers[index]!(name, () => step(index + 1)) : base();
					return step(0);
				},
				definition: name => extensions.find(ext => ext.tools.has(name))?.tools.get(name)?.definition,
			};
		}, () => undefined);
	}

	stop(id: string, byAgent: boolean): Subagent {
		const agent = this.agents.get(id);
		if (!agent) throw new Error(`Unknown subagent: ${id}`);
		agent.stoppedByAgent = byAgent;
		if (agent.status === "queued") this.finish(agent, "stopped");
		agent.controller.abort();
		return agent;
	}

	dispose(): void {
		this.disposed = true;
		for (const agent of this.agents.values()) {
			if (agent.status === "queued") agent.status = "stopped";
			agent.controller.abort();
		}
	}

	private pump(): void {
		for (const agent of this.agents.values()) {
			if ([...this.agents.values()].filter(other => other.status === "running").length >= MAX_RUNNING) return;
			if (agent.status === "queued" && !this.disposed) void this.run(agent);
		}
	}

	private async run(agent: Subagent): Promise<void> {
		agent.status = "running";
		agent.startedAt = Date.now();
		this.onChange();
		try {
			const session = agent.session = await this.createSession(agent);
			const abort = () => void session.abort();
			if (agent.controller.signal.aborted) abort();
			else agent.controller.signal.addEventListener("abort", abort, { once: true });
			session.subscribe(event => this.handleEvent(agent, event));
			if (!agent.controller.signal.aborted) await session.prompt(agent.task, { expandPromptTemplates: false });

			const messages = session.messages;
			const status = agent.controller.signal.aborted ? "stopped" : statusOf(messages);
			agent.answer = textOf(lastAssistant(messages)) || endingOf(messages);
			this.finish(agent, status, status === "failed" ? lastAssistant(messages)?.errorMessage : undefined);
		} catch (error) {
			this.finish(agent, agent.controller.signal.aborted ? "stopped" : "failed", error instanceof Error ? error.message : String(error));
		} finally {
			agent.streaming = undefined;
			agent.saved = agent.session ? [...agent.session.messages] : [];
			agent.session?.dispose();
			agent.session = undefined;
			registry.delete(agent.id);
			this.onChange();
		}
	}

	private finish(agent: Subagent, status: Status, error?: string): void {
		agent.status = status;
		agent.finishedAt = Date.now();
		if (error) agent.error = error;
		if (!this.disposed && !(status === "stopped" && agent.stoppedByAgent)) this.onFinish(agent);
		this.pump();
	}

	private handleEvent(agent: Subagent, event: AgentSessionEvent): void {
		if (event.type === "message_update" && event.message.role === "assistant") agent.streaming = event.message;
		if (event.type === "tool_execution_start" && !event.parentToolCallId) (agent.running ??= new Map()).set(event.toolCallId, undefined);
		if (event.type === "tool_execution_update" && agent.running?.has(event.toolCallId)) agent.running.set(event.toolCallId, event.partialResult);
		if (event.type === "tool_execution_end") agent.running?.delete(event.toolCallId);
		if (event.type === "message_end") {
			agent.streaming = undefined;
			const { message } = event;
			if (message.role === "assistant") {
				this.pi.appendUsage({ kind: "subagent", provider: message.provider, model: message.model, usage: message.usage, note: agent.title });
			}
		}
		this.onChange();
	}

	private settings(): SettingsManager {
		return SettingsManager.create(this.ctx.cwd, getAgentDir(), { projectTrusted: this.ctx.isProjectTrusted() });
	}

	/** The user's extensions and other resources, except this extension. */
	private async loadResources(settingsManager = this.settings()): Promise<DefaultResourceLoader> {
		const resourceLoader = new DefaultResourceLoader({
			cwd: this.ctx.cwd, agentDir: getAgentDir(), settingsManager, extensionFactories: BUILTIN_EXTENSIONS,
			extensionsOverride: base => ({ ...base, extensions: base.extensions.filter(ext => dirname(ext.resolvedPath) !== this.selfDirectory) }),
		});
		await resourceLoader.reload();
		return resourceLoader;
	}

	private async createSession(agent: Subagent): Promise<AgentSession> {
		const { ctx, pi } = this;
		const cwd = ctx.cwd;
		const agentDir = getAgentDir();
		const parentFile = ctx.sessionManager.getSessionFile();
		const directory = this.directory;
		const sessionManager = parentFile && directory
			? SessionManager.create(cwd, directory, { id: agent.id, parentSession: parentFile })
			: SessionManager.inMemory(cwd, { id: agent.id });
		sessionManager.appendSessionInfo(agent.title);

		const settingsManager = this.settings();
		const resourceLoader = await this.loadResources(settingsManager);

		registry.set(agent.id, { title: agent.title, parentBranch: () => ctx.sessionManager.getBranch() });
		// Sharing the parent's runtime gives the child the same providers, including ones registered at runtime.
		const modelRegistry = ctx.modelRegistry as unknown as { runtime?: unknown };
		const modelRuntime = typeof modelRegistry.runtime === "object" && modelRegistry.runtime !== null
			? modelRegistry.runtime as ModelRuntime : undefined;
		const { session } = await createAgentSession({
			cwd, agentDir, resourceLoader, sessionManager, settingsManager,
			...(modelRuntime ? { modelRuntime } : {}),
			...(ctx.model ? { model: ctx.model } : {}),
			thinkingLevel: pi.getThinkingLevel(),
			tools: pi.getActiveTools().filter(name => !EXCLUDED_TOOLS.has(name)),
		});
		await session.bindExtensions(ctx.hasUI ? { uiContext: childUi(ctx.ui, agent.title), mode: "rpc" } : {});
		return session;
	}
}
