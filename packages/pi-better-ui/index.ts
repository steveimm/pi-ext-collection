import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTiming } from "./timing.js";
import { registerStickyPrompt } from "./sticky.js";
import { createPinLayout, registerPin } from "./pin.js";
import { registerInputStatus } from "./input-status.js";
import { registerRedraw } from "./redraw.js";
import { registerToolRows } from "./tool-rows.js";

export default function (pi: ExtensionAPI) {
	registerTiming(pi);
	const redraw = registerRedraw(pi);
	registerInputStatus(pi, redraw);
	registerToolRows(pi, redraw);
	const pin = registerPin(pi);
	registerStickyPrompt(pi, (tui, chat, theme) => {
		pin.requestRender = () => tui.requestRender();
		return createPinLayout(tui, chat, pin, theme).root;
	});
}
