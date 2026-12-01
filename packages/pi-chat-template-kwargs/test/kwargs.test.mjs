import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

// OVERRIDES_FILE_PATH binds getAgentDir() at module load, so the env must be set before import.
const agentDir = mkdtempSync(join(tmpdir(), "ctk-kwargs-test-"));
process.env.PI_CODING_AGENT_DIR = agentDir;
after(() => rmSync(agentDir, { recursive: true, force: true }));

const { canonicalize, isKwargs, loadOverrides, saveOverrides, OVERRIDES_FILE_PATH } = await import("../kwargs.ts");

test("isKwargs accepts plain objects only", () => {
	assert.equal(isKwargs({ a: 1 }), true);
	assert.equal(isKwargs({}), true);
	assert.equal(isKwargs([]), false);
	assert.equal(isKwargs("a"), false);
	assert.equal(isKwargs(1), false);
	assert.equal(isKwargs(null), false);
});

test("canonicalize is key-order independent and stable", () => {
	assert.equal(canonicalize({ a: 1, b: 2 }), canonicalize({ b: 2, a: 1 }));
	assert.equal(canonicalize({ x: { b: 1, a: 2 }, y: [1, 2] }), canonicalize({ y: [1, 2], x: { a: 2, b: 1 } }));
	assert.notEqual(canonicalize({ a: 1 }), canonicalize({ a: 2 }));
	assert.notEqual(canonicalize({ a: [1, 2] }), canonicalize({ a: [2, 1] }), "arrays keep their order");
});

test("OVERRIDES_FILE_PATH lives in the agent dir", () => {
	assert.equal(OVERRIDES_FILE_PATH, join(getAgentDir(), "chat-template-kwargs.json"));
});

test("loadOverrides returns [] for a missing file", () => {
	assert.deepEqual(loadOverrides(), []);
});

test("saveOverrides/loadOverrides round-trip", () => {
	const saved = [{ a: 1, b: 2 }, { c: true }];
	saveOverrides(saved);
	assert.deepEqual(loadOverrides(), saved);
});

test("loadOverrides rejects anything that is not a JSON array of objects", () => {
	for (const content of ['{"a":1}', '"a"', "1", "[1]", "[{\"a\":1}, 2]"]) {
		writeFileSync(join(agentDir, "chat-template-kwargs.json"), content, "utf8");
		assert.throws(() => loadOverrides(), /the file must contain a JSON array of objects/, `rejected ${content}`);
	}
	writeFileSync(join(agentDir, "chat-template-kwargs.json"), "not json", "utf8");
	assert.throws(() => loadOverrides(), SyntaxError, "parse errors surface as-is");
});
