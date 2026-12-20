import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const WIDGET_KEY = "pi-better-ui/redraw";

/** Returns a function that redraws the TUI, for changes that arrive between frames, such as other extensions' notes. */
export function registerRedraw(pi: ExtensionAPI): () => void {
	let requestRender: (() => void) | undefined;
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		// An empty widget is the only way an extension reaches the TUI.
		ctx.ui.setWidget(WIDGET_KEY, tui => {
			requestRender = () => tui.requestRender();
			return { render: () => [], invalidate() {} };
		}, { placement: "belowEditor" });
	});
	pi.on("session_shutdown", (_event, ctx) => {
		requestRender = undefined;
		if (ctx.mode === "tui") ctx.ui.setWidget(WIDGET_KEY, undefined);
	});
	return () => requestRender?.();
}
