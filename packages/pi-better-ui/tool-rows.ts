import { keyHint, type ExtensionAPI, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Box, Container, replaceControlCharacters, stripTerminalSequences, Text, visibleWidth, type Component } from "@earendil-works/pi-tui";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type Context = Parameters<RenderCall>[2];

const BUILTIN = new Set(["bash", "powershell", "read", "edit", "write", "grep", "find", "ls"]);
const SHELLS = new Set(["bash", "powershell"]);
// Same limits as Pi's generic tool rows.
const COLLAPSED_ARGS_CHARS = 100;
const PREVIEW_LINES = 10;

/** A component drawn after a prefix on its first line and an indent on the others. */
class Framed implements Component {
	constructor(readonly inner: Component, private readonly first: string, private readonly rest: string) {}

	render(width: number): string[] {
		const lines = this.inner.render(Math.max(1, width - visibleWidth(this.rest)));
		return lines.map((line, index) => (index ? this.rest : this.first) + line);
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

/** A tool's own framed box, such as edit's header and diff, drawn without the box's background and padding. */
class Unboxed implements Component {
	constructor(readonly box: Box) {}

	render(width: number): string[] {
		return this.box.children.flatMap(child => child.render(width));
	}

	invalidate(): void {
		this.box.invalidate();
	}
}

const unwrap = (component: Component | undefined) => component instanceof Framed ? component.inner : component;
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

/** Draws tool rows without a background: a status icon, the call line, and the tool's output below. */
export function registerToolRows(pi: ExtensionAPI): void {
	pi.registerToolRenderer((name, next) => {
		const base = next();
		if (base?.renderCall && !BUILTIN.has(name)) return base;

		const ownCall = base?.renderCall;
		const ownResult = base?.renderResult ?? previewResult;
		return {
			...base,
			renderShell: "self",
			renderCall(args, theme, context) {
				const pad = " ".repeat(context.outputPad);
				// Built-in call renderers also start the row's clock for the Elapsed line, so they always run.
				const own = ownCall?.(args, theme, { ...context, lastComponent: SHELLS.has(name) ? undefined : unwrap(context.lastComponent) });
				const line = SHELLS.has(name) ? new Text(shellText(name, args, theme), 0, 0)
					: own instanceof Box ? new Unboxed(own) : own ?? new Text(argsText(name, args, theme, context.expanded), 0, 0);
				return new Framed(line, `${pad}${statusIcon(theme, context)} `, `${pad}  `);
			},
			renderResult(result, options, theme, context) {
				const pad = " ".repeat(context.outputPad + 2);
				return new Framed(ownResult(result, options, theme, { ...context, lastComponent: unwrap(context.lastComponent) }), pad, pad);
			},
		};
	});
}
