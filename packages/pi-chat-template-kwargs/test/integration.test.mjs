import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createJiti } from "jiti";

const agentDir = mkdtempSync(join(tmpdir(), "ctk-test-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
const file = join(agentDir, "chat-template-kwargs.json");
after(() => rmSync(agentDir, { recursive: true, force: true }));

// index.ts imports its sibling modules with .js specifiers, which plain Node cannot map to .ts,
// so load it through jiti (a direct dependency of @earendil-works/pi-coding-agent). initTheme
// comes from the same jiti instance so the theme singleton matches the one the extension sees.
const jiti = createJiti(import.meta.url, { moduleCache: false });
const { initTheme } = await jiti.import("@earendil-works/pi-coding-agent");
initTheme(undefined, false);
const ext = (await jiti.import("../index.ts")).default;

// ---------- extension factory: commands + hooks ----------
const handlers = new Map();
const commands = new Map();
const statuses = [];
ext({
	on: (name, fn) => handlers.set(name, fn),
	registerCommand: (name, def) => commands.set(name, def),
	events: { emit: (channel, data) => statuses.push([channel, data.key, data.text]) },
});
const command = commands.get("ctk");
const before = handlers.get("before_provider_request");
const sessionStart = handlers.get("session_start");
assert.ok(command && before && sessionStart, "ctk command + hooks registered");

const notifications = [];
const theme = {
	fg: (color, text) => `<fg:${color}>${text}</fg>`,
	bg: (color, text) => `<bg:${color}>${text}</bg>`,
	bold: (text) => `<b>${text}</b>`,
	style: (key, _style) => `<k:${key}>`,
};
const tui = { requestRender: () => {}, terminal: { rows: 40, columns: 200 } };
let currentComponent = undefined;
const baseUi = {
	notify: (message, type) => notifications.push([message, type]),
	theme,
	select: async () => undefined,
	editor: async () => undefined,
	confirm: async () => true,
	custom: (factory, _opts) => new Promise(resolve => {
		currentComponent = factory(tui, theme, {}, resolve);
	}),
};
const ctx = { mode: "tui", ui: baseUi, model: { api: "openai-completions" } };
const last = (arr) => arr.at(-1);
const drive = (keys) => { for (const key of keys) currentComponent.handleInput(key); };
const render = () => currentComponent.render(200).join("\n");

writeFileSync(file, JSON.stringify([{ a: 1, b: 2 }, { c: true, b: 9 }]), "utf8");

test("session start reloads saved overrides; nothing active until enabled", async () => {
	await sessionStart({ reason: "resume" }, ctx);
	assert.equal(notifications.length, 0, "resume without active state is quiet");
	assert.equal(await before({ payload: { x: 1 } }, ctx), undefined, "nothing applied while nothing is enabled");
});

test("/ctk <override> makes one active, key-order independent", async () => {
	await command.handler('{"b":2,"a":1}', ctx);
	assert.deepEqual(last(notifications), ['Turned on chat_template_kwargs override {"a":1,"b":2}', "info"]);
	const payload = { model: "m", chat_template_kwargs: { a: 99, y: 0 } };
	assert.deepEqual(await before({ payload }, ctx), { model: "m", chat_template_kwargs: { a: 1, b: 2, y: 0 } }, "active override merged last, key by key");
	assert.deepEqual(last(statuses), ["pi-better-ui:input-status", "pi-chat-template-kwargs", 'ctk: {"a":1,"b":2}']);
});

test("non-matching provider is untouched", async () => {
	assert.equal(await before({ payload: { x: 1 } }, { ...ctx, model: { api: "anthropic-messages" } }), undefined);
});

test("TUI: toggle view shows state, space merges combinations, esc syncs status", async () => {
	const toggleP = command.handler("", ctx);
	assert.ok(currentComponent, "custom view opened");
	assert.match(render(), /● \{"a":1,"b":2\}/, "item enabled after /ctk <override>");
	assert.match(render(), /○ \{"c":true,"b":9\}/, "second item off");
	drive(["\x1b[B", " "]); // down, toggle second
	assert.match(render(), /● \{"c":true,"b":9\}/);
	assert.deepEqual(await before({ payload: { chat_template_kwargs: {} } }, ctx),
		{ chat_template_kwargs: { a: 1, b: 9, c: true } }, "merged combination of both enabled items, later wins conflicts");
	drive(["\x1b"]);
	await toggleP;
	assert.deepEqual(last(statuses), ["pi-better-ui:input-status", "pi-chat-template-kwargs", 'ctk: {"a":1,"b":9,"c":true}']);
});

test("/ctk off clears everything", async () => {
	await command.handler("off", ctx);
	assert.deepEqual(last(notifications), ["Turned off every chat_template_kwargs override.", "info"]);
	assert.equal(await before({ payload: { chat_template_kwargs: { a: 99 } } }, ctx), undefined);
	assert.deepEqual(last(statuses), ["pi-better-ui:input-status", "pi-chat-template-kwargs", undefined]);
});

test("unknown argument is an error", async () => {
	await command.handler('{"nope":true}', ctx);
	assert.deepEqual(last(notifications), ["Unknown override: {\"nope\":true}", "error"]);
});

test("argument completions list saved overrides and off", () => {
	const completions = command.getArgumentCompletions("");
	assert.ok(completions.some(c => c.value === "off" && c.description === "Turn off every override"));
	assert.ok(completions.some(c => c.value === '{"a":1,"b":2}'));
});

test("TUI: create a new override in view, saved to file, list refreshes", async () => {
	const createP = command.handler("", ctx);
	drive(["n"]);
	assert.ok(!render().includes("selectedBg"), "no preview row while creating");
	for (const ch of '{"d":42}') drive([ch]);
	drive(["\r"]);
	assert.match(render(), /○ \{"d":42\}/, "list shows the new override right after save");
	assert.ok(render().includes("selectedBg"), "back in list mode with preview");
	assert.ok(JSON.parse(readFileSync(file, "utf8")).some(o => o.d === 42), "override written to file");
	drive(["\x1b"]);
	await createP;
});

test("TUI: delete the highlighted override, with in-view confirm", async () => {
	const deleteP = command.handler("", ctx);
	drive(["\x1b[B"]); // move to second item {"c":true,"b":9}
	drive(["d"]);
	assert.match(render(), /<fg:warning>Delete this override\?/, "in-view confirmation, house style");
	drive(["\x1b"]); // cancel first
	assert.equal(JSON.parse(readFileSync(file, "utf8")).length, 3, "cancel keeps the item");
	drive(["d", "\r"]); // confirm
	assert.equal(JSON.parse(readFileSync(file, "utf8")).length, 2, "confirm deletes from file");
	assert.ok(!render().includes('{"c":true,"b":9}'), "list no longer shows the deleted item");
	drive(["\x1b"]);
	await deleteP;
});

test("TUI: invalid draft stays in create mode with a warning", async () => {
	const invalidP = command.handler("", ctx);
	drive(["n"]);
	drive(['{', '"']);
	drive(["\r"]);
	assert.match(render(), /<fg:warning>Invalid JSON/, "warning shown for broken JSON");
	drive(["\x1b"]); // back out, nothing saved
	assert.equal(JSON.parse(readFileSync(file, "utf8")).length, 2);
	drive(["\x1b"]);
	await invalidP;
});

test("broken file shape blocks /ctk with a load error", async () => {
	writeFileSync(file, '{"a":1}', "utf8");
	const freshHandlers = new Map();
	const freshCommands = new Map();
	ext({ on: (name, fn) => freshHandlers.set(name, fn), registerCommand: (name, def) => freshCommands.set(name, def), events: { emit() {} } });
	const printCtx = { ...ctx, mode: "print" };
	notifications.length = 0;
	await freshHandlers.get("session_start")({ reason: "startup" }, printCtx);
	assert.match(last(notifications)[0], /Failed to load .*chat-template-kwargs\.json/, "load error reported");
});
