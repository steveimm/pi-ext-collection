import { CustomEditor, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

/** Other extensions emit `{ key, text }` on this channel to show text in the input box's bottom border. Omit text to remove it. */
export const INPUT_STATUS_CHANNEL = "pi-better-ui:input-status";

const WIDGET_KEY = "pi-better-ui/input-status";

type BorderRenderer = { renderBottomBorder(this: CustomEditor, width: number, hiddenLineCount: number): string };

export function registerInputStatus(pi: ExtensionAPI): void {
	const statuses = new Map<string, string>();
	let theme: (() => Theme) | undefined;
	let requestRender: (() => void) | undefined;
	pi.events.on(INPUT_STATUS_CHANNEL, data => {
		const { key, text } = (data ?? {}) as { key?: unknown; text?: unknown };
		if (typeof key !== "string") return;
		if (typeof text === "string" && text) statuses.set(key, text);
		else statuses.delete(key);
		requestRender?.();
	});

	// Patching the class instead of replacing the editor keeps extensions that wrap Pi's editor, such as pi-background, working.
	const prototype = CustomEditor.prototype as unknown as BorderRenderer;
	const saved = Object.getOwnPropertyDescriptor(prototype, "renderBottomBorder");
	const original = prototype.renderBottomBorder;
	function renderBottomBorder(this: CustomEditor, width: number, hiddenLineCount: number): string {
		const text = theme && statuses.size ? ` ${[...statuses.values()].join(" · ")} ` : "";
		if (!text || visibleWidth(text) + 8 > width) return original.call(this, width, hiddenLineCount);
		return original.call(this, width - visibleWidth(text) - 1, hiddenLineCount) + theme!().fg("muted", text) + this.borderColor("─");
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		theme = () => ctx.ui.theme;
		prototype.renderBottomBorder = renderBottomBorder;
		// An empty widget gives access to the TUI, so a status emitted after the last frame still shows.
		ctx.ui.setWidget(WIDGET_KEY, tui => {
			requestRender = () => tui.requestRender();
			return { render: () => [], invalidate() {} };
		}, { placement: "belowEditor" });
	});
	pi.on("session_shutdown", (_event, ctx) => {
		theme = undefined;
		requestRender = undefined;
		if (ctx.mode === "tui") ctx.ui.setWidget(WIDGET_KEY, undefined);
		if (prototype.renderBottomBorder !== renderBottomBorder) return;
		if (saved) Object.defineProperty(prototype, "renderBottomBorder", saved);
		else delete (prototype as Partial<BorderRenderer>).renderBottomBorder;
	});
}
