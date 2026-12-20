import {
	AssistantMessageComponent, createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition,
	createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition, estimateTokens, getMarkdownTheme, getSelectListTheme,
	ToolExecutionComponent, UserMessageComponent,
	type ExtensionAPI, type ExtensionContext, type Theme, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
	Container, matchesKey, SelectList, Spacer, stripTerminalSequences, Text, truncateToWidth, type Component, type TUI,
} from "@earendil-works/pi-tui";
import { messagesOf, type Message, type Status, type Subagent, type SubagentManager, type ToolPartial } from "./manager.js";

type AnyTool = ToolDefinition<any, any, any>;
type Color = Parameters<Theme["fg"]>[0];

const ICONS: Record<Status, [Color, string]> = {
	queued: ["dim", "○"], running: ["accent", "●"], completed: ["success", "✓"], failed: ["error", "✗"], stopped: ["warning", "■"],
};
// Saved transcripts have no live session, so built-in tools render with their own definitions.
const BUILTIN_TOOLS: Record<string, (cwd: string) => AnyTool> = {
	bash: createBashToolDefinition, read: createReadToolDefinition, edit: createEditToolDefinition, write: createWriteToolDefinition,
	grep: createGrepToolDefinition, find: createFindToolDefinition, ls: createLsToolDefinition,
};

export function formatElapsed(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
	return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}

// Same thresholds as Pi's footer token counts.
function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

/** Output tokens of finished responses, plus an estimate for the one streaming. */
function outputTokens(agent: Subagent): number {
	const finished = messagesOf(agent).reduce((sum, message) =>
		message.role === "assistant" ? sum + (message.usage.output || estimateTokens(message)) : sum, 0);
	return finished + (agent.streaming ? estimateTokens(agent.streaming) : 0);
}

export function describe(agent: Subagent): string {
	const elapsed = agent.startedAt ? ` ${formatElapsed((agent.finishedAt ?? Date.now()) - agent.startedAt)}` : "";
	const tokens = outputTokens(agent);
	return `${agent.status}${elapsed}${tokens ? ` · ${formatTokens(tokens)} ${tokens === 1 ? "token" : "tokens"}` : ""}`;
}

export const icon = (theme: Theme, status: Status) => theme.fg(...ICONS[status]);

const isBlank = (line: string) => stripTerminalSequences(line).trim() === "";

/** Output lines behind a dim │ bar that ends in ╰, like pi-better-ui's tool rows. Blank lines at either end are dropped. */
export class Barred implements Component {
	constructor(private readonly inner: Component, private readonly pad: number, private readonly theme: Theme) {}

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

const hint = (theme: Theme, key: string, action: string) => theme.style(key, { fg: "text", bold: true }) + theme.fg("dim", ` ${action}`);

/** The /agents dialog, drawn like the other extensions' dialogs. Resolves to the chosen label's index. */
export function pickSubagent(ctx: ExtensionContext, labels: string[]): Promise<number | undefined> {
	return ctx.ui.custom<number | undefined>((tui, theme, _keys, done) => {
		const list = new SelectList(labels.map((label, index) => ({ value: String(index), label })), Math.min(labels.length, 10), getSelectListTheme());
		list.onSelect = item => done(Number(item.value));
		list.onCancel = () => done(undefined);
		const border = (text: string) => theme.fg("border", text);
		const hints = [hint(theme, "↑/↓", "select"), hint(theme, "enter", "view"), hint(theme, "esc", "close")].join(" · ");
		return {
			capturesViewportInput: true,
			render(width: number) {
				const inner = Math.max(1, width - 4);
				const body = [theme.fg("accent", theme.bold("Subagents")), ...list.render(inner), theme.fg("dim", "─".repeat(inner)),
					...new Text(hints, 0, 0).render(inner)];
				return [
					border(`╭${"─".repeat(Math.max(0, width - 2))}╮`),
					...body.map(line => `${border("│")} ${truncateToWidth(line, inner, "…", true)} ${border("│")}`),
					border(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
				];
			},
			handleInput(data: string) {
				list.handleInput(data);
				tui.requestRender();
			},
			invalidate() {
				list.invalidate();
			},
		};
	});
}

class AgentList implements Component {
	focused = false;

	constructor(private readonly ui: SubagentUi) {}

	invalidate(): void {}

	render(width: number): readonly string[] {
		const rows = this.ui.rows();
		if (rows.length < 2 && !this.ui.viewing()) return [];

		const theme = this.ui.theme();
		const active = this.focused || this.ui.viewing() !== undefined;
		return rows.map((agent, index) => {
			const cursor = active && index === this.ui.selected ? theme.fg("accent", "›") : " ";
			const name = agent ? agent.title : "Main session";
			const viewed = agent?.id === this.ui.viewing()?.id || (!agent && this.ui.viewing() === undefined);
			const line = `${cursor} ${viewed ? theme.fg("accent", "●") : theme.fg("dim", "○")} ${viewed ? theme.bold(name) : name}`;
			return truncateToWidth(agent ? `${line}${theme.fg("dim", ` · ${describe(agent)}`)}` : line, width, "");
		});
	}

	handleInput(data: string): void {
		this.ui.handleListKey(data);
	}
}

/** A subagent's messages, built like Pi builds its own chat. It takes the chat's place while the subagent is viewed. */
class SubagentChat implements Component {
	private body = new Container();
	private count = 0;
	private pending = new Map<string, ToolExecutionComponent>();
	private partials = new Map<string, ToolPartial | undefined>();
	private streamingComponent: AssistantMessageComponent | undefined;
	private expanded: boolean;
	private hideThinking: boolean;

	constructor(private readonly ui: SubagentUi, public agent: Subagent) {
		this.expanded = ui.toolsExpanded();
		this.hideThinking = ui.hideThinking();
		this.sync();
	}

	show(agent: Subagent): void {
		this.agent = agent;
		this.body = new Container();
		this.count = 0;
		this.pending.clear();
		this.partials.clear();
		this.streamingComponent = undefined;
		this.sync();
	}

	sync(): void {
		const messages = messagesOf(this.agent);
		if (messages.length < this.count) return this.show(this.agent);

		const fresh = messages.slice(this.count);
		if (fresh.length && this.streamingComponent) {
			this.body.removeChild(this.streamingComponent);
			this.streamingComponent = undefined;
		}
		for (const message of fresh) this.add(message);
		this.count = messages.length;

		for (const [id, partial] of this.agent.running ?? []) {
			const component = this.pending.get(id);
			if (!component || (this.partials.has(id) && this.partials.get(id) === partial)) continue;
			this.partials.set(id, partial);
			component.markExecutionStarted();
			if (partial) component.updateResult({ ...partial, isError: false }, true);
		}

		const streaming = this.agent.streaming;
		if (streaming?.role === "assistant") {
			if (this.streamingComponent) this.streamingComponent.updateContent(streaming, true);
			else this.body.addChild(this.streamingComponent = this.ui.assistant(streaming));
		} else if (this.streamingComponent) {
			this.body.removeChild(this.streamingComponent);
			this.streamingComponent = undefined;
		}
	}

	private add(message: Message): void {
		if (message.role === "user") {
			const text = typeof message.content === "string" ? message.content
				: message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
			if (!text) return;
			if (this.body.children.length) this.body.addChild(new Spacer(1));
			this.body.addChild(new UserMessageComponent(text, getMarkdownTheme(), this.ui.outputPad()));
		} else if (message.role === "assistant") {
			this.body.addChild(this.ui.assistant(message));
			for (const block of message.content) {
				if (block.type !== "toolCall") continue;
				const component = this.ui.tool(this.agent, block.name, block.id, block.arguments);
				this.body.addChild(component);
				if (message.stopReason === "aborted" || message.stopReason === "error") {
					component.updateResult({ content: [{ type: "text", text: message.errorMessage ?? "Operation aborted" }], isError: true });
				} else {
					this.pending.set(block.id, component);
				}
			}
		} else if (message.role === "toolResult") {
			this.pending.get(message.toolCallId)?.updateResult(message);
			this.pending.delete(message.toolCallId);
		}
	}

	invalidate(): void {
		this.body.invalidate();
	}

	render(width: number): readonly string[] {
		// Pi's Ctrl+O and thinking toggles only update its own chat, so follow them here.
		if (this.hideThinking !== this.ui.hideThinking()) {
			this.hideThinking = this.ui.hideThinking();
			this.show(this.agent);
		}
		if (this.expanded !== this.ui.toolsExpanded()) {
			this.expanded = this.ui.toolsExpanded();
			for (const child of this.body.children) if (child instanceof ToolExecutionComponent) child.setExpanded(this.expanded);
		}
		return this.body.render(width);
	}
}

export class SubagentUi {
	selected = 0;
	private tui: TUI | undefined;
	private list: AgentList | undefined;
	private editor: Component | undefined;
	private below: Component | undefined;
	private chat: { document: Container; main: Component; view: SubagentChat } | undefined;
	private readonly dismissed = new Set<string>();
	private readonly definitions = new Map<string, AnyTool | undefined>();
	private readonly timer: NodeJS.Timeout;
	private readonly removeInput: () => void;

	constructor(private readonly pi: ExtensionAPI, private readonly ctx: ExtensionContext, private readonly manager: SubagentManager) {
		ctx.ui.setWidget("pi-subagent", tui => {
			this.tui = tui;
			return this.list = new AgentList(this);
		}, { placement: "belowEditor" });
		this.removeInput = ctx.ui.onTerminalInput(data => this.handleTerminalInput(data));
		this.timer = setInterval(() => {
			if ([...manager.agents.values()].some(agent => agent.status === "running")) this.tui?.requestRender();
		}, 1000);
		this.timer.unref();
	}

	dispose(): void {
		clearInterval(this.timer);
		this.removeInput();
		this.restoreChat();
		this.ctx.ui.setWidget("pi-subagent", undefined);
	}

	theme(): Theme {
		return this.ctx.ui.theme;
	}

	outputPad(): number {
		return this.pi.getSettings().outputPad ?? 1;
	}

	toolsExpanded(): boolean {
		return this.ctx.ui.getToolsExpanded();
	}

	hideThinking(): boolean {
		return this.pi.getSettings().hideThinkingBlock ?? false;
	}

	/** The main session first, then subagents that have not been dismissed. */
	rows(): (Subagent | undefined)[] {
		return [undefined, ...[...this.manager.agents.values()].filter(agent => !this.dismissed.has(agent.id))];
	}

	viewing(): Subagent | undefined {
		return this.chat?.view.agent;
	}

	dismissFinished(): void {
		for (const agent of this.manager.agents.values()) {
			if (agent.status !== "queued" && agent.status !== "running") this.dismissed.add(agent.id);
		}
		this.refresh();
	}

	refresh(): void {
		this.selected = Math.min(this.selected, this.rows().length - 1);
		this.chat?.view.sync();
		this.tui?.requestRender();
	}

	assistant(message: Extract<Message, { role: "assistant" }>): AssistantMessageComponent {
		return new AssistantMessageComponent(message, this.hideThinking(), getMarkdownTheme(), undefined, this.outputPad());
	}

	tool(agent: Subagent, name: string, id: string, args: unknown): ToolExecutionComponent {
		const base = () => agent.session?.getToolDefinition(name) ?? this.manager.renderers?.definition(name) ?? this.builtinDefinition(name);
		const definition = (this.manager.renderers?.resolve(name, base) ?? base()) as AnyTool | undefined;
		const component = new ToolExecutionComponent(name, id, args, { showImages: false, outputPad: this.outputPad() }, definition, this.tui!, this.ctx.cwd);
		component.setExpanded(this.toolsExpanded());
		return component;
	}

	private builtinDefinition(name: string): AnyTool | undefined {
		if (!this.definitions.has(name)) this.definitions.set(name, BUILTIN_TOOLS[name]?.(this.ctx.cwd));
		return this.definitions.get(name);
	}

	/** Shows a subagent's transcript in place of the main chat, or the main chat again when agent is undefined. */
	open(agent: Subagent | undefined): void {
		if (!agent) {
			this.restoreChat();
			this.focusEditor();
			return this.refresh();
		}

		const row = this.rows().indexOf(agent);
		if (row > 0) this.selected = row;
		if (this.chat) {
			this.chat.view.show(agent);
		} else {
			// No extension API reaches the chat. Pi mounts its document first in both TUI modes, with the chat as its last child.
			const document = this.tui?.children[0] as Container | undefined;
			if (!document?.children?.length) return this.ctx.ui.notify("Cannot find Pi's chat to show the subagent.", "error");
			const main = document.children[document.children.length - 1]!;
			this.chat = { document, main, view: new SubagentChat(this, agent) };
			document.children[document.children.length - 1] = this.chat.view;
		}
		// Rows drawn before the extensions' renderers load are rebuilt once they are ready.
		if (!this.manager.renderers) void this.manager.loadRenderers().then(() => {
			if (!this.chat) return;
			this.chat.view.show(this.chat.view.agent);
			this.refresh();
		});
		this.refresh();
		this.tui?.requestRender(true);
	}

	private restoreChat(): void {
		if (!this.chat) return;

		const { document, main, view } = this.chat;
		const index = document.children.indexOf(view);
		if (index >= 0) document.children[index] = main;
		this.chat = undefined;
		this.tui?.requestRender(true);
	}

	handleListKey(data: string): void {
		const rows = this.rows();
		if (matchesKey(data, "up")) {
			if (this.selected > 0) this.selected--;
			else this.focusEditor();
		} else if (matchesKey(data, "down")) {
			if (this.selected < rows.length - 1) this.selected++;
			else this.passDown(data);
		} else if (matchesKey(data, "enter")) {
			this.open(rows[this.selected]);
		} else if (matchesKey(data, "x")) {
			const agent = rows[this.selected];
			if (agent) this.manager.stop(agent.id, false);
		} else {
			this.focusEditor();
			this.editor?.handleInput?.(data);
		}
		this.refresh();
	}

	/** Down the editor has no use for enters the list. Up from what Down left the list for returns to its last row. */
	private handleTerminalInput(data: string): { consume: boolean } | undefined {
		if (!this.list || (this.rows().length < 2 && !this.viewing())) return undefined;

		const focused = this.focused();
		if (focused && focused === this.below && matchesKey(data, "up")) return this.focusList(this.rows().length - 1);
		// Extensions such as pi-background wrap the editor, so match its getText.
		if (!focused || !matchesKey(data, "down") || typeof focused.getText !== "function") return undefined;

		// The editor gets Down first and keeps it if its display changes, as when the cursor moves or a suggestion is picked.
		const width = this.tui!.terminal.columns;
		const before = focused.render(width).join("\n");
		focused.handleInput?.(data);
		if (this.focused() === focused && focused.render(width).join("\n") !== before) return { consume: true };
		this.editor = focused;
		return this.focusList(this.viewing() ? this.selected : 1);
	}

	private focusList(row: number): { consume: boolean } {
		this.selected = row;
		this.tui!.setFocus(this.list!);
		this.refresh();
		return { consume: true };
	}

	// Down past the last row goes through the editor, so a footer that takes focus from it (pi-background) comes next.
	private passDown(data: string): void {
		this.focusEditor();
		this.editor?.handleInput?.(data);
		const focused = this.focused();
		if (focused === this.editor) this.tui?.setFocus(this.list!);
		else this.below = focused ?? undefined;
	}

	private focused(): (Component & { getText?(): string }) | null | undefined {
		// The TUI interface leaves this out, but Pi's TUI implements it.
		return (this.tui as (TUI & { getFocusedComponent?(): (Component & { getText?(): string }) | null }) | undefined)?.getFocusedComponent?.();
	}

	private focusEditor(): void {
		if (this.editor && this.tui) this.tui.setFocus(this.editor);
	}
}
