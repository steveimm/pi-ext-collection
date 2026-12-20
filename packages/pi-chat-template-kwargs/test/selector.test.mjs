import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { showOverrideSelector } from "../selector.ts";

initTheme(undefined, false);

const theme = {
	fg: (color, text) => `<fg:${color}>${text}</fg>`,
	bg: (color, text) => `<bg:${color}>${text}</bg>`,
	bold: (text) => `<b>${text}</b>`,
	style: (key, _style) => `<k:${key}>`,
};
const tui = { requestRender: () => {}, terminal: { rows: 40, columns: 200 } };

function open(items) {
	let doneValue = "pending";
	const calls = { toggled: [], removed: [], drafts: [] };
	const component = showOverrideSelector({
		ui: { custom: (factory, _opts) => factory(tui, theme, {}, value => { doneValue = value; }) },
	}, {
		getItems: () => items,
		getPreview: () => "__preview__",
		toggle: value => {
			calls.toggled.push(value);
			const item = items.find(i => i.value === value);
			if (item) item.on = !item.on;
		},
		validateDraft: draft => {
			calls.drafts.push(draft);
			const text = draft.trim();
			let parsed;
			try {
				parsed = JSON.parse(text);
			} catch {
				return "Invalid JSON: expected value";
			}
			if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "top level must be a JSON object";
			if (items.some(i => i.value === text)) return "This override already exists";
			items.push({ value: text, label: text, on: false });
			return undefined;
		},
		remove: value => {
			calls.removed.push(value);
			const index = items.findIndex(i => i.value === value);
			if (index >= 0) items.splice(index, 1);
		},
	});
	const lines = (width = 200) => component.render(width).join("\n");
	return { component, calls, lines, isDone: () => doneValue !== "pending" };
}

test("list mode renders title, preview, bullets, separator, and hints", () => {
	const items = [
		{ value: '{"a":1}', label: '{"a":1}', on: true },
		{ value: '{"b":2}', label: '{"b":2}', on: false },
	];
	const view = open(items);
	const out = view.lines();
	assert.match(out, /<fg:accent><b>Chat template kwargs<\/b><\/fg>/, "title is accent bold");
	assert.match(out, /<bg:selectedBg>__preview__/, "preview row is highlighted");
	assert.match(out, /● \{"a":1\}/, "enabled item has filled bullet");
	assert.match(out, /○ \{"b":2\}/, "disabled item has hollow bullet");
	assert.match(out, /─{196}/, "separator line");
	assert.match(out, /<k:↑\/↓><fg:dim> select<\/fg> · <k:space><fg:dim> toggle<\/fg> · <k:n><fg:dim> new<\/fg> · <k:d><fg:dim> delete<\/fg> · <k:esc><fg:dim> close<\/fg>/, "list hints use house style");
	assert.ok(!out.includes("ctrl+"), "no ctrl+ keys advertised");
});

test("space toggles the highlighted item, arrows move the cursor", () => {
	const items = [
		{ value: '{"a":1}', label: '{"a":1}', on: false },
		{ value: '{"b":2}', label: '{"b":2}', on: false },
	];
	const view = open(items);
	view.component.handleInput(" ");
	assert.deepEqual(view.calls.toggled, ['{"a":1}'], "space toggles highlighted item");
	assert.match(view.lines(), /● \{"a":1\}/, "bullet flipped to filled");
	view.component.handleInput("\x1b[B"); // down
	view.component.handleInput(" ");
	assert.deepEqual(view.calls.toggled, ['{"a":1}', '{"b":2}'], "cursor moves, second item toggled");
	assert.match(view.lines(), /● \{"b":2\}/);
});

test("delete confirms in view: esc cancels, enter removes and refreshes the list", () => {
	const items = [
		{ value: '{"a":1}', label: '{"a":1}', on: true },
		{ value: '{"b":2}', label: '{"b":2}', on: false },
	];
	const view = open(items);
	view.component.handleInput("d");
	let out = view.lines();
	assert.match(out, /<fg:warning>Delete this override\?/, "confirm asks with warning style");
	assert.match(out, /<fg:text>\{"a":1\}<\/fg>/, "confirm shows the highlighted item");
	assert.match(out, /<k:enter><fg:dim> delete<\/fg> · <k:esc><fg:dim> back<\/fg>/, "confirm hints use house style");
	assert.ok(!out.includes("selectedBg"), "no preview row in confirm mode");
	view.component.handleInput("\x1b");
	assert.equal(view.calls.removed.length, 0, "esc cancels delete");
	assert.match(view.lines(), /● \{"a":1\}/, "back in list, item still there");

	view.component.handleInput("d");
	view.component.handleInput("\r");
	assert.deepEqual(view.calls.removed, ['{"a":1}'], "enter confirms delete of highlighted item");
	out = view.lines();
	assert.ok(!out.includes('{"a":1}'), "list updated after delete");
	assert.match(out, /○ \{"b":2\}/, "remaining item keeps its state");
});

test("create mode: no preview row, editor typing with cursor, invalid stays, valid saves and refreshes", () => {
	const items = [{ value: '{"a":1}', label: '{"a":1}', on: true }];
	const view = open(items);
	view.component.handleInput("n");
	let out = view.lines();
	assert.ok(!out.includes("selectedBg"), "no preview row while creating");
	const allLines = out.split("\n");
	const instructionIndex = allLines.findIndex(line => line.includes("Type the override as a JSON object"));
	const firstBorderIndex = allLines.findIndex((line, index) => index > 0 && line.includes("─"));
	assert.ok(instructionIndex >= 0, "instruction rendered");
	assert.ok(instructionIndex < firstBorderIndex, "instruction sits on top of the input box");
	assert.match(out, /<k:enter><fg:dim> save<\/fg> · <k:shift\+enter><fg:dim> newline<\/fg> · <k:esc><fg:dim> back<\/fg>/, "create hints use house style");

	for (const ch of '{"c":3') view.component.handleInput(ch);
	out = view.lines();
	assert.match(out, /\{"c":3/, "typed text visible in the editor");
	view.component.handleInput("\x7f"); // backspace
	assert.ok(!view.lines().includes('"c":3'), "backspace deletes");
	view.component.handleInput("3");
	view.component.handleInput("}");
	assert.match(view.lines(), /\{"c":3\}/);

	view.component.handleInput("\r");
	assert.equal(items.length, 2, "valid draft saved");
	assert.match(view.lines(), /○ \{"c":3\}/, "list refreshed with the new item after save");
	assert.ok(view.lines().includes("selectedBg"), "preview row back in list mode");
});

test("create mode rejects broken JSON and duplicates without saving", () => {
	const items = [{ value: '{"a":1}', label: '{"a":1}', on: true }];
	const view = open(items);
	view.component.handleInput("n");
	for (const ch of '{"c":3') view.component.handleInput(ch);
	view.component.handleInput("\r");
	let out = view.lines();
	assert.match(out, /<fg:warning>Invalid JSON/, "invalid JSON shows warning and stays in create mode");
	assert.ok(!out.includes("selectedBg"), "still no preview row while creating");

	view.component.handleInput("\x1b"); // back to list, editor cleared
	view.component.handleInput("n"); // create mode again
	for (const ch of '{"a":1}') view.component.handleInput(ch);
	view.component.handleInput("\r");
	out = view.lines();
	assert.match(out, /<fg:warning>This override already exists/, "duplicate rejected in view");
	assert.equal(items.length, 1, "nothing saved for duplicate");
	view.component.handleInput("\x1b");
	assert.match(view.lines(), /● \{"a":1\}/, "esc backs out of create mode");
});

test("ctrl+c, ctrl+j, ctrl+g are not special-cased in create mode", () => {
	const items = [{ value: '{"a":1}', label: '{"a":1}', on: true }];
	const view = open(items);
	view.component.handleInput("n");
	for (const key of ["\x03", "\x0a", "\x07"]) {
		view.component.handleInput(key);
	}
	assert.ok(!view.lines().includes("selectedBg"), "still in create mode, no crash");
	view.component.handleInput("\x1b");
	assert.match(view.lines(), /● \{"a":1\}/, "back to list after ctrl keys");
});

test("esc closes only from list mode; empty list shows a hint", () => {
	const items = [];
	const view = open(items);
	assert.match(view.lines(), /No saved overrides\. Press n to create one\./, "empty state message");
	view.component.handleInput("n");
	view.component.handleInput("\x1b");
	assert.equal(view.isDone(), false, "esc from create mode does not close the view");
	view.component.handleInput("\x1b");
	assert.equal(view.isDone(), true, "esc from list mode closes the view");
});
