import { keyHint, type ExtensionAPI, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import {
	Box, Container, replaceControlCharacters, stripTerminalSequences, Text, visibleWidth, type Component,
} from "@earendil-works/pi-tui";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type Context = Parameters<RenderCall>[2];

// Pi's own tools. Other tools that draw their own call line keep their look.
const PI_TOOLS = new Set(["bash", "powershell", "read", "edit", "write", "grep", "find", "ls", "codemode"]);
const SHELLS = new Set(["bash", "powershell"]);
// Same limits as Pi's generic tool rows.
const COLLAPSED_ARGS_CHARS = 100;
const PREVIEW_LINES = 10;
/** Other extensions emit `{ toolCallId, key, text }` on this channel to add a note to a tool call's status line. Omit text to remove it. */
export const TOOL_NOTE_CHANNEL = "pi-better-ui:tool-note";

type RowState = { result?: ResultRow };

/** Pi's duration format for tool rows: 4.2s, then 1m 30s and 2h 3m 4s. */
function formatDuration(ms: number): string {
	const seconds = ms / 1000;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const total = Math.floor(seconds);
	const minutes = Math.floor(total / 60);
	if (minutes < 60) return `${minutes}m ${total % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${total % 60}s`;
}

const isBlank = (line: string) => stripTerminalSequences(line).trim() === "";

/** Drops blank lines at both ends, so the bar starts and ends on text. */
function trimBlank(lines: readonly string[]): string[] {
	let start = 0;
	let end = lines.length;
	while (start < end && isBlank(lines[start]!)) start++;
	while (end > start && isBlank(lines[end - 1]!)) end--;
	return lines.slice(start, end);
}

/** A dim │ before each output line, and ╰ before the last one when it closes the row. */
const barred = (lines: readonly string[], pad: string, theme: Theme, closes = true) =>
	lines.map((line, index) => `${pad}${theme.fg("dim", closes && index === lines.length - 1 ? "╰" : "│")} ${line}`);

/** A Pi tool's own call text, such as write's header and file content, split at the first blank line. */
const textPart = (text: Component, part: "header" | "body"): Component => ({
	render: width => {
		const lines = text.render(width);
		const blank = lines.findIndex(isBlank);
		if (blank < 0) return part === "header" ? lines : [];
		return part === "header" ? lines.slice(0, blank) : lines.slice(blank + 1);
	},
	invalidate: () => text.invalidate(),
});

/** Green behind added lines and red behind removed ones: edit's diff, and everything write writes. */
function tintChanges(name: string, lines: string[], width: number, theme: Theme): string[] {
	if (name !== "edit" && name !== "write") return lines;
	const open = (paint: (text: string) => string) => paint("\0").split("\0")[0]!;
	const added = open(text => theme.fg("toolDiffAdded", text));
	const removed = open(text => theme.fg("toolDiffRemoved", text));
	// A theme without colors returns plain text, so there is no prefix to match.
	if (!added || !removed) return lines;
	return lines.map(line => {
		const color = name === "write" ? (/^\.\.\. \(\d+ more lines/.test(stripTerminalSequences(line)) ? undefined : "toolSuccessBg")
			: line.startsWith(added) ? "toolSuccessBg" : line.startsWith(removed) ? "toolErrorBg" : undefined;
		if (!color) return line;
		// Styles inside the line reset the background, so it opens again after each reset.
		const background = open(text => theme.bg(color, text));
		const padded = line + " ".repeat(Math.max(0, width - visibleWidth(line)));
		return background + padded.replace(/\x1b\[(?:0?|49|0;[\d;]*)m/g, reset => reset + background) + "\x1b[49m";
	});
}

/** Lines of a tool's own call component, such as edit's diff or codemode's script, read at render time because the tool rebuilds it. */
const boxPart = (box: Box | Container, part: "header" | "body"): Component => ({
	render: width => (part === "header" ? box.children.slice(0, 1) : box.children.slice(1)).flatMap(child => child.render(width)),
	invalidate: () => box.invalidate(),
});

/** The call: a status icon before its header, and any output the call itself draws, such as edit's diff, below it. */
class CallRow implements Component {
	constructor(
		readonly inner: Component,
		private readonly name: string,
		private readonly header: Component,
		private readonly body: Component | undefined,
		private readonly icon: string,
		private readonly pad: string,
		private readonly theme: Theme,
		private readonly state: RowState,
		private readonly notes: () => string,
	) {}

	render(width: number): string[] {
		const inner = Math.max(1, width - this.pad.length - 2);
		const [first = "", ...rest] = this.header.render(inner);
		const lines = [`${this.pad}${this.icon} ${first}`, ...rest.map(line => `${this.pad}  ${line}`)];
		const body = this.body ? tintChanges(this.name, trimBlank(this.body.render(inner)), inner, this.theme) : [];
		// Until a result arrives, the call ends the row, with the notes as its status line.
		if (!this.state.result) {
			const notes = this.notes();
			return [...lines, ...barred(notes ? [...body, this.theme.fg("dim", notes)] : body, this.pad, this.theme)];
		}
		if (!body.length) return lines;
		return [...lines, ...barred(body, this.pad, this.theme, this.state.result.render(width).length === 0)];
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

/** The tool's output behind the bar, ending in a status line with the duration and other extensions' notes. */
class ResultRow implements Component {
	constructor(
		readonly inner: Component,
		private readonly pad: string,
		private readonly theme: Theme,
		private readonly durationMs: number | undefined,
		private readonly notes: () => string,
	) {}

	render(width: number): string[] {
		const inner = Math.max(1, width - this.pad.length - 2);
		const lines = trimBlank(this.inner.render(inner));
		const notes = this.notes();
		const last = lines.at(-1)?.trimEnd();
		// Tools such as bash end with their own Elapsed or Took line, which becomes the status line.
		if (last !== undefined && /^(Elapsed|Took) \d/.test(stripTerminalSequences(last).trim())) {
			if (notes && visibleWidth(last) + visibleWidth(notes) + 3 <= inner) lines[lines.length - 1] = last + this.theme.fg("dim", ` · ${notes}`);
			else if (notes) lines.push(this.theme.fg("dim", notes));
		} else {
			const status = [this.durationMs === undefined ? "" : `Took ${formatDuration(this.durationMs)}`, notes].filter(Boolean).join(" · ");
			if (status) lines.push(this.theme.fg("dim", status));
		}
		return barred(lines, this.pad, this.theme);
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

const unwrap = (component: Component | undefined) => component instanceof CallRow || component instanceof ResultRow ? component.inner : component;
const plain = (text: string) => stripTerminalSequences(text).split("\n").map(replaceControlCharacters).join("\n");

function statusIcon(theme: Theme, context: Context): string {
	if (context.isError) return theme.fg("error", "✗");
	if (!context.isPartial) return theme.fg("success", "✓");
	return context.executionStarted ? theme.fg("accent", "●") : theme.fg("dim", "○");
}

function shellText(name: string, rawArgs: unknown, theme: Theme): string {
	const args = rawArgs as { command?: unknown; timeout?: unknown } | undefined;
	const command = typeof args?.command === "string" && args.command ? args.command : "...";
	const timeout = args?.timeout ? theme.fg("muted", ` (timeout ${args.timeout}s)`) : "";
	return theme.fg("toolTitle", theme.bold(`${name} ${command}`)) + timeout;
}

/** Pi's generic call header: every argument as key=value, or one per line when expanded. */
function argsText(name: string, args: unknown, theme: Theme, expanded: boolean): string {
	const header = theme.fg("toolTitle", theme.bold(name));
	const entries = args && typeof args === "object" && !Array.isArray(args) ? Object.entries(args) : args == null ? [] : [["args", args]];
	if (!entries.length) return header;

	if (expanded) {
		const lines = entries.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
			return `  ${key}: ${plain(text.replace(/\t/g, "   ")).split("\n").join("\n    ")}`;
		});
		return `${header}\n${theme.fg("muted", lines.join("\n"))}`;
	}
	const pairs = entries.map(([key, value]) => `${key}=${JSON.stringify(value) ?? String(value)}`).join(" ");
	return `${header} ${theme.fg("muted", pairs.length > COLLAPSED_ARGS_CHARS ? `${pairs.slice(0, COLLAPSED_ARGS_CHARS - 3)}...` : pairs)}`;
}

/** Pi's generic output preview, for tools without their own result renderer. */
const previewResult: RenderResult = (result, options, theme) => {
	const output = result.content.flatMap(part => part.type === "text" ? [plain(part.text)] : []).join("\n");
	if (!output) return new Container();

	const lines = output.split("\n");
	const shown = options.expanded ? lines : lines.slice(0, PREVIEW_LINES);
	let text = shown.map(line => theme.fg("toolOutput", line)).join("\n");
	if (lines.length > shown.length) {
		text += `${theme.fg("muted", `\n... (${lines.length - shown.length} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
	}
	return new Text(text, 0, 0);
};

/** Draws tool rows without a background: a status icon, the call line, and the tool's output below behind a │ bar. */
export function registerToolRows(pi: ExtensionAPI, redraw: () => void): void {
	const notes = new Map<string, Map<string, string>>();
	pi.events.on(TOOL_NOTE_CHANNEL, data => {
		const { toolCallId, key, text } = (data ?? {}) as { toolCallId?: unknown; key?: unknown; text?: unknown };
		if (typeof toolCallId !== "string" || typeof key !== "string") return;
		const row = notes.get(toolCallId) ?? new Map<string, string>();
		if (typeof text === "string" && text) row.set(key, text);
		else row.delete(key);
		if (row.size) notes.set(toolCallId, row);
		else notes.delete(toolCallId);
		redraw();
	});
	pi.on("session_shutdown", () => notes.clear());
	const notesOf = (toolCallId: string) => () => [...(notes.get(toolCallId)?.values() ?? [])].join(" · ");

	pi.registerToolRenderer((name, next) => {
		const base = next();
		if (base?.renderCall && !PI_TOOLS.has(name)) return base;

		const ownCall = base?.renderCall;
		const ownResult = base?.renderResult ?? previewResult;
		return {
			...base,
			renderShell: "self",
			renderCall(args, theme, context) {
				const pad = " ".repeat(context.outputPad);
				const icon = statusIcon(theme, context);
				// Built-in call renderers also start the row's clock for the Elapsed line, so they always run.
				const own = ownCall?.(args, theme, { ...context, lastComponent: SHELLS.has(name) ? undefined : unwrap(context.lastComponent) });
				const rowNotes = notesOf(context.toolCallId);
				if (own instanceof Box || own instanceof Container) {
					return new CallRow(own, name, boxPart(own, "header"), boxPart(own, "body"), icon, pad, theme, context.state, rowNotes);
				}
				if (own && !SHELLS.has(name)) {
					return new CallRow(own, name, textPart(own, "header"), textPart(own, "body"), icon, pad, theme, context.state, rowNotes);
				}
				const line = SHELLS.has(name) ? new Text(shellText(name, args, theme), 0, 0) : new Text(argsText(name, args, theme, context.expanded), 0, 0);
				return new CallRow(line, name, line, undefined, icon, pad, theme, context.state, rowNotes);
			},
			renderResult(result, options, theme, context) {
				const own = ownResult(result, options, theme, { ...context, lastComponent: unwrap(context.lastComponent) });
				const row = new ResultRow(own, " ".repeat(context.outputPad), theme, context.durationMs, notesOf(context.toolCallId));
				(context.state as RowState).result = row;
				return row;
			},
		};
	});
}
