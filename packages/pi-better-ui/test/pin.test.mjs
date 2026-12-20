import assert from "node:assert/strict";
import test from "node:test";
import { initTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import { getKeybindings, ScrollView, stripTerminalSequences, Text, TuiAltScreen, visibleWidth, VStack } from "@earendil-works/pi-tui";
import { createPinLayout, PIN_ENTRY_TYPE, pinnableMessages, pinnedMessage, registerPin, showPinList } from "../pin.ts";
import { assertKeyHints } from "../../../test/helpers.mjs";

const { renderLayoutFrame, getScrollViewBox } = await import(new URL("./layout.js", import.meta.resolve("@earendil-works/pi-tui")));
const { theme } = await import(new URL("./modes/interactive/theme/theme.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
initTheme("dark");

function history() {
	const session = SessionManager.inMemory();
	session.appendMessage({ role: "user", content: [{ type: "text", text: "Original question" }, { type: "image", data: "", mimeType: "image/png" }], timestamp: Date.now() });
	session.appendMessage({ role: "assistant", content: [{ type: "thinking", thinking: "PRIVATE_THINKING" },
		{ type: "text", text: Array.from({ length: 100 }, (_, i) => `ANSWER_${i}`).join("\n\n") }], timestamp: Date.now() });
	session.appendCustomEntry("pi-better-ui/worked", { text: "Worked for 1s" });
	return session;
}

test("the pin list includes user and assistant text and restores branch-local pins without changing model context", () => {
	const session = history();
	const events = new Map();
	const messages = pinnableMessages(session.getBranch());
	assert.equal(messages.length, 2);
	assert.equal(messages[0].text, "Original question\n\n[Image]");
	assert(!JSON.stringify(messages).includes("PRIVATE_THINKING"));
	assert(!JSON.stringify(messages).includes("Worked for"));
	const before = session.buildSessionProjection().messages;
	session.appendCustomEntry(PIN_ENTRY_TYPE, { id: messages[1].id });
	assert.deepEqual(pinnedMessage(session.getBranch()), messages[1]);
	assert.deepEqual(session.buildSessionProjection().messages, before);
	const state = registerPin({ on: (name, handler) => events.set(name, handler), registerCommand() {} });
	events.get("session_start")({}, { sessionManager: session });
	assert.deepEqual(state.message, messages[1]);
	session.appendCustomEntry(PIN_ENTRY_TYPE, { id: null });
	events.get("session_tree")({}, { sessionManager: session });
	assert.equal(state.message, undefined);
	assert.deepEqual(session.buildSessionProjection().messages, before);
});

test("the pinned pane uses one third of the viewport and scrolls separately from the chat", () => {
	const terminal = { columns: 100, rows: 24, write() {} };
	const tui = new TuiAltScreen(terminal);
	const chatScroll = new ScrollView(new Text("CHAT\n".repeat(100), 0, 0), { primary: true });
	const chat = new VStack([{ component: chatScroll, basis: 0, grow: 1 }, new Text("EDITOR", 0, 0)]);
	const state = { message: undefined, requestRender() {} };
	const pane = createPinLayout(tui, chat, state, () => theme);
	const frame = () => renderLayoutFrame(pane.root, terminal.columns, terminal.rows, () => {});
	assert.equal(getScrollViewBox(frame(), chatScroll).rect.width, 100);
	state.message = pinnableMessages(history().getBranch())[1];
	let split = frame();
	assert.equal(getScrollViewBox(split, chatScroll).rect.width, 66);
	assert.equal(getScrollViewBox(split, pane.scroll).rect.width, 33);
	assert.equal(split.primaryScrollView, chatScroll);
	assert(split.lines.map(stripTerminalSequences).some(line => line.includes("Pinned · Assistant")));
	pane.scroll.scrollBy(30);
	split = frame();
	assert.equal(chatScroll.scrollTop, 0);
	assert.equal(pane.scroll.scrollTop, 30);
	terminal.columns = 47;
	split = frame();
	assert(split.lines.every(line => visibleWidth(line) <= 47));
	state.message = undefined;
	assert.equal(getScrollViewBox(frame(), chatScroll).rect.width, 47);
});

test("the x at the top right of the pinned pane unpins on click and leaves other clicks alone", () => {
	const terminal = { columns: 100, rows: 24, write() {} };
	const tui = new TuiAltScreen(terminal);
	const chat = new ScrollView(new Text("CHAT", 0, 0), { primary: true });
	let unpinned = 0;
	const state = { message: pinnableMessages(history().getBranch())[1], requestRender() {}, unpin() { unpinned++; } };
	const { root, pane } = createPinLayout(tui, chat, state, () => theme);
	const heading = renderLayoutFrame(root, terminal.columns, terminal.rows, () => {}).lines[0];
	assert.match(stripTerminalSequences(heading), /Pinned · Assistant +x $/);
	assert.equal(visibleWidth(heading), 100);
	const mouse = (type, x, y = 0) => pane.handleMouse({ type, button: "left", x, y, width: 33, height: 24 });
	assert.equal(mouse("press", 3), undefined);
	assert.equal(mouse("press", 31, 1), undefined);
	assert.deepEqual(mouse("press", 31), { handled: true });
	assert.equal(unpinned, 0);
	assert.deepEqual(mouse("click", 31), { handled: true });
	assert.equal(unpinned, 1);
	assert.equal(pane.handleMouse({ type: "click", button: "left", x: 2, y: 0, width: 3, height: 24 }), undefined);
	assert.equal(unpinned, 1);
});

test("the pin list pins from the list, offers unpin only on the pinned message, and stays open", async () => {
	const tui = new TuiAltScreen({ columns: 90, rows: 25, write() {} });
	tui.requestRender = () => {};
	const state = { message: undefined, requestRender() {} };
	let list;
	const ctx = { sessionManager: history(), ui: { custom: factory => new Promise(done => {
		list = factory(tui, theme, getKeybindings(), done);
	}) } };
	const opened = showPinList(ctx, state, message => { state.message = message; });
	const text = () => list.render(80).map(stripTerminalSequences).join("\n");
	const lines = list.render(80);
	assert(text().includes("Assistant: ANSWER_0"));
	assert(lines.every(line => visibleWidth(line) === 80));
	assert.match(stripTerminalSequences(lines[0]), /^╭─+╮$/);
	assert.match(stripTerminalSequences(lines.at(-1)), /^╰─+╯$/);
	assertKeyHints(lines.find(line => stripTerminalSequences(line).includes("p pin")), ["↑/↓", "p", "esc"]);
	list.handleInput("\r");
	assert.equal(state.message, undefined);
	list.handleInput("p");
	assert.equal(state.message.role, "assistant");
	assertKeyHints(list.render(80).find(line => stripTerminalSequences(line).includes("x unpin")), ["↑/↓", "x", "esc"]);
	assert(!text().includes("p pin"));
	list.handleInput("\x1b[B");
	assert(text().includes("p pin") && !text().includes("x unpin"));
	list.handleInput("x");
	assert.equal(state.message.role, "assistant");
	list.handleInput("p");
	assert.equal(state.message.role, "user");
	assert(text().includes("x unpin"));
	list.handleInput("x");
	assert.equal(state.message, undefined);
	assert(text().includes("p pin"));
	list.handleInput("\x1b");
	await opened;
});

test("the pin list explains that pinning requires fullscreen in regular mode", async () => {
	let list;
	const ctx = { sessionManager: history(), ui: { custom: factory => new Promise(done => {
		list = factory({ terminal: { rows: 25 }, requestRender() {} }, theme, getKeybindings(), done);
	}) } };
	const opened = showPinList(ctx, { message: undefined }, () => assert.fail("Must not pin in regular mode"));
	list.render(80);
	list.handleInput("p");
	assert(list.render(80).map(stripTerminalSequences).join("\n").includes("Pinning requires fullscreen mode."));
	list.handleInput("\x1b");
	await opened;
});
