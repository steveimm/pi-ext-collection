import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { until } from "../../../test/helpers.mjs";

const packagePath = fileURLToPath(new URL("..", import.meta.url));
const betterUi = fileURLToPath(new URL("../../pi-better-ui", import.meta.url));
const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle/cli.js");
const quote = value => `'${value.replace(/'/g, `'\\''`)}'`;
const textOf = message => typeof message.content === "string" ? message.content
	: message.content.filter(part => part.type === "text").map(part => part.text).join("\n");

async function run(mode) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-permissions-")));
	copyFileSync(new URL("fixtures/provider.js", import.meta.url), join(root, "provider.js"));
	mkdirSync(join(root, "agent"));
	const socket = `pi-permissions-${randomUUID()}`;
	let started = false;
	function tmux(...args) {
		const result = spawnSync("tmux", ["-f", "/dev/null", "-L", socket, ...args], { encoding: "utf8", timeout: 5000 });
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(result.stderr);
		return result.stdout;
	}
	const keys = (...args) => tmux("send-keys", "-t", "verify", ...args);
	const screen = () => stripTerminalSequences(tmux("capture-pane", "-t", "verify", "-p"));
	async function wait(predicate, label) {
		try { await until(predicate); } catch (error) { throw new Error(`Timed out: ${label}`, { cause: error }); }
	}
	function messages() {
		const directory = join(root, "sessions");
		const file = existsSync(directory) && readdirSync(directory).find(name => name.endsWith(".jsonl"));
		if (!file) return [];
		return readFileSync(join(directory, file), "utf8").trim().split("\n").map(line => JSON.parse(line))
			.filter(entry => entry.type === "message").map(entry => entry.message);
	}
	const lastToolResult = () => textOf(messages().findLast(message => message.role === "toolResult")).trim();
	async function send(text) {
		rmSync(join(root, "settled"), { force: true });
		keys("-l", text);
		keys("Enter");
	}
	const settled = () => wait(() => existsSync(join(root, "settled")), "run settled");
	async function answer(expected, choice) {
		await wait(() => screen().includes("→ Allow") && screen().includes(expected), `prompt with ${expected}`);
		if (choice === "Reject") keys("Down");
		keys("Enter");
		await settled();
	}
	async function choose(index, label) {
		keys("-l", "/permissions");
		keys("Enter");
		await wait(() => screen().includes("Auto mode classifier: session model"), "permissions menu");
		for (let i = 0; i < index; i++) keys("Down");
		keys("Enter");
		await wait(() => new RegExp(`─ ${label} ─\\s*$`, "m").test(screen()), `${label} in the input box`);
	}

	try {
		const command = ["env", `PI_CODING_AGENT_DIR=${join(root, "agent")}`, "PI_OFFLINE=1", "PI_SKIP_VERSION_CHECK=1", "PI_TELEMETRY=0",
			process.execPath, cli, "--offline", "--no-approve", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files",
			"--provider", "permissions-test", "--model", "test", "--session-dir", join(root, "sessions"), "--tui-mode", mode,
			"-e", betterUi, "-e", packagePath, "-e", join(root, "provider.js")].map(quote).join(" ");
		tmux("new-session", "-d", "-s", "verify", "-x", "100", "-y", "32", "-c", root, "sleep 600");
		started = true;
		tmux("set-option", "-w", "-t", "verify", "remain-on-exit", "on");
		tmux("respawn-pane", "-k", "-t", "verify", "-c", root, `exec ${command}`);
		await wait(() => /─ yolo mode ─\s*$/m.test(screen()), "yolo mode in the input box");

		await send("run: echo YOLO_OK");
		await settled();
		assert.equal(lastToolResult(), "YOLO_OK");

		await choose(1, "manual mode");
		assert.deepEqual(JSON.parse(readFileSync(join(root, "agent/pi-permissions.json"), "utf8")), { mode: "manual" });
		await send("read: agent/pi-permissions.json");
		await settled();
		assert.match(lastToolResult(), /"mode": "manual"/);
		await send("run: echo MANUAL_ALLOW");
		await answer("Allow bash?", "Allow");
		assert.equal(lastToolResult(), "MANUAL_ALLOW");
		await send("run: echo MANUAL_REJECT");
		await answer("Allow bash?", "Reject");
		assert.equal(lastToolResult(), "The user rejected this tool call.");
		assert.equal(messages().at(-1).role, "toolResult", "A rejection must stop the run before the next model reply.");

		await choose(2, "auto mode");
		await send("run: echo AUTO_SAFE");
		await settled();
		assert.equal(lastToolResult(), "AUTO_SAFE");
		await send("run: echo danger-zone");
		await answer("Auto mode flagged this call: It looks dangerous.", "Allow");
		assert.equal(lastToolResult(), "danger-zone");
		await send("run: echo explode-now");
		await answer("Auto mode could not classify this call: fixture classifier failure", "Reject");
		const requests = readFileSync(join(root, "classifier.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
		assert.equal(requests.length, 3);
		assert(requests.every(request => request.reasoning === "low"));
		assert.match(requests[0].text, /User: run: echo AUTO_SAFE/);
		assert.match(requests[0].text, /Prior action: bash\(\{"command":"echo MANUAL_REJECT"\}\)/);
		assert(!requests[0].text.includes("FINAL_REPLY"));

		keys("-l", "/quit");
		keys("Enter");
		await wait(() => tmux("display-message", "-p", "-t", "verify", "#{pane_dead}").trim() === "1", "shutdown");
		console.log(`${mode}: modes, read-only tools, approval prompts, rejection, classifier verdicts, and the input box label passed.`);
	} catch (error) {
		if (started) console.error(tmux("capture-pane", "-t", "verify", "-p", "-S", "-60"));
		throw error;
	} finally {
		if (started) spawnSync("tmux", ["-L", socket, "kill-server"]);
		rmSync(root, { recursive: true, force: true });
	}
}

await run("fullscreen");
await run("regular");
