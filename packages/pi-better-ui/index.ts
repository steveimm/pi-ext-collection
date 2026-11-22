import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTiming } from "./timing.js";
import { registerStickyPrompt } from "./sticky.js";
import { createPeekLayout, registerPeek } from "./peek.js";

export default function (pi: ExtensionAPI) {
	registerTiming(pi);
	const pin = registerPeek(pi);
	registerStickyPrompt(pi, (tui, chat, theme) => {
		pin.requestRender = () => tui.requestRender();
		return createPeekLayout(tui, chat, pin, theme).root;
	});
}
