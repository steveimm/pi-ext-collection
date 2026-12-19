import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { until } from "../../../test/helpers.mjs";

const packagePath = fileURLToPath(new URL("..", import.meta.url));
const background = fileURLToPath(new URL("../../pi-background", import.meta.url));
const queue = fileURLToPath(new URL("../../pi-queue-message", import.meta.url));
const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "bundle/cli.js");
const quote = value => `'${value.replace(/'/g, `'\\''`)}'`;

async function run(mode, order) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-better-ui-")));
	const fixture = join(root, "provider.js");
	copyFileSync(new URL("fixtures/provider.js", import.meta.url), fixture);
	mkdirSync(join(root, "agent"));
	writeFileSync(join(root, "agent/settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 64 } }));
	const socket = `pi-better-ui-${randomUUID()}`;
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
	async function send(text) { keys("-l", text); keys("Enter"); await sleep(60); }
	function entries() {
		const directory = join(root, "sessions");
		const file = existsSync(directory) && readdirSync(directory).find(name => name.endsWith(".jsonl"));
		return file ? readFileSync(join(directory, file), "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
	}
	const completions = () => entries().filter(entry => entry.type === "custom" && entry.customType === "pi-better-ui/worked");
	async function state() {
		rmSync(join(root, "ui-state.json"), { force: true });
		keys("C-y");
		await wait(() => existsSync(join(root, "ui-state.json")), "UI snapshot");
		return JSON.parse(readFileSync(join(root, "ui-state.json"), "utf8"));
	}
	async function complete(name, expectedCount) {
		writeFileSync(join(root, `release-${name}`), "");
		await wait(() => completions().length === expectedCount, "completion metadata");
		await wait(() => existsSync(join(root, "settled")), "agent settled");
		await wait(() => screen().includes("Worked for"), "completion line");
	}
	try {
		const extensions = order === "first" ? [packagePath, background, queue] : order === "last" ? [background, queue, packagePath] : [packagePath];
		const command = ["env", `PI_CODING_AGENT_DIR=${join(root, "agent")}`, "PI_OFFLINE=1", "PI_SKIP_VERSION_CHECK=1", "PI_TELEMETRY=0",
			process.execPath, cli, "--offline", "--no-approve", "--no-extensions", "--no-mcp", "--no-skills", "--no-context-files",
			"--provider", "better-ui-test", "--model", "test", "--session-dir", join(root, "sessions"), "--tui-mode", mode,
			...extensions.flatMap(path => ["-e", path]), "-e", fixture].map(quote).join(" ");
		tmux("new-session", "-d", "-s", "verify", "-x", "100", "-y", "32", "-c", root, "sleep 600");
		started = true;
		tmux("set-option", "-w", "-t", "verify", "remain-on-exit", "on");
		tmux("respawn-pane", "-k", "-t", "verify", "-c", root, `exec ${command}`);
		await wait(() => screen().includes("0.0%/128k"), "Pi startup");
		await send("FIRST first question");
		await wait(() => screen().includes("Working • 1s"), "live duration beside Working");
		await complete("FIRST", 1);
		assert.match(completions()[0].data.text, /^Worked for \d+s • \d{1,2}:\d{2} [AP]M$/);
		assert(!screen().includes("Working "));
		await send("/test-legacy-timing");
		assert.equal((await state()).mode, mode);
		if (mode === "regular") {
			assert(!screen().split("\n")[0].includes("› FIRST"));
			await send("/pin");
			await wait(() => screen().includes("p pin"), "regular pin list");
			keys("p");
			await wait(() => screen().includes("Pinning requires fullscreen mode."), "regular pin constraint");
			keys("Escape");
			await wait(() => !screen().includes("esc close"), "regular pin list closed");
			await send("/test-mode fullscreen");
		}
		await wait(() => screen().split("\n")[0].includes("› FIRST first question"), "first sticky prompt");
		await send("/pin");
		await wait(() => screen().includes("Assistant: FIRST_ANSWER_1"), "pin list");
		assert(screen().split("\n").some(line => /╭─+╮/.test(line)), "The pin list must have a border.");
		keys("Down", "p");
		await wait(() => screen().includes("Pinned · You") && screen().includes("x unpin"), "pinned user message");
		keys("Up");
		await wait(() => screen().includes("p pin") && !screen().includes("x unpin"), "pin action on another message");
		keys("p");
		await wait(() => screen().includes("Pinned · Assistant") && screen().includes("x unpin"), "pin replaced");
		keys("Escape");
		await wait(() => !screen().includes("esc close"), "pin list closed");
		assert.equal(screen().split("\n")[0].indexOf("│"), 66);
		assert.equal(entries().filter(entry => entry.type === "custom" && entry.customType === "pi-better-ui/pin").length, 2);
		const beforePinWheel = (await state()).scrollTop;
		keys("-l", "\x1b[<65;90;12M".repeat(5));
		await wait(() => !screen().split("\n").some(line => /\bFIRST_ANSWER_1\b/.test(line.slice(67))), "pinned pane scrolling");
		assert.equal((await state()).scrollTop, beforePinWheel);
		keys("-l", "\x1b[<64;90;12M".repeat(30));
		await wait(() => screen().split("\n").some(line => /\bFIRST_ANSWER_1\b/.test(line.slice(67))), "pinned pane top");
		assert.equal((await state()).scrollTop, beforePinWheel);
		tmux("resize-window", "-t", "verify", "-x", "80", "-y", "32");
		await wait(() => screen().split("\n")[0].indexOf("│") === 53, "pinned pane resize ratio");
		tmux("resize-window", "-t", "verify", "-x", "100", "-y", "32");
		await wait(() => screen().split("\n")[0].indexOf("│") === 66, "restored pane width");
		await send("/test-reload");
		await wait(() => screen().includes("Pinned · Assistant"), "pin restored after reload");
		if (mode === "fullscreen") {
			await send("/quit");
			await wait(() => tmux("display-message", "-p", "-t", "verify", "#{pane_dead}").trim() === "1", "pinned session shutdown");
			const pinnedSession = join(root, "sessions", readdirSync(join(root, "sessions")).find(name => name.endsWith(".jsonl")));
			tmux("respawn-pane", "-k", "-t", "verify", "-c", root, `exec ${command} --session ${quote(pinnedSession)}`);
			await wait(() => screen().includes("Pinned · Assistant"), "pin restored after process restart");
		}
		keys("C-Home");
		await wait(() => (screen().split("\n")[0] ?? "").includes("›") === false, "header hidden at transcript start");
		keys("C-End");
		await wait(() => screen().split("\n")[0].includes("› FIRST"), "return to latest");
		const longPrompt = `SECOND second question ${"한글 😀 longer prompt ".repeat(15)}`;
		await send(longPrompt);
		await wait(() => existsSync(join(root, "started-SECOND")), "second response");
		await complete("SECOND", 2);
		await wait(() => screen().split("\n")[0].includes("› SECOND second question"), "new sticky prompt");
		assert(screen().includes("Pinned · Assistant"));
		assert(screen().split("\n").some(line => /\bFIRST_ANSWER_1\b/.test(line.slice(67))));
		keys("-l", "draft stays");
		keys("C-M-Up");
		await wait(() => screen().split("\n").slice(0, 3).some(line => /\bSECOND_ANSWER_1\b/.test(line.slice(0, 66))), "jump to latest response start");
		keys("C-M-Up");
		await wait(() => screen().split("\n").slice(0, 3).some(line => /\bFIRST_ANSWER_1\b/.test(line.slice(0, 66))), "jump to previous assistant response");
		keys("C-M-Down");
		await wait(() => screen().split("\n").slice(0, 3).some(line => /\bSECOND_ANSWER_1\b/.test(line.slice(0, 66))), "jump to next assistant response");
		assert.equal((await state()).text, "draft stays");
		assert(screen().split("\n").some(line => /\bFIRST_ANSWER_1\b/.test(line.slice(67))));
		keys("End", "C-u", "C-End");
		const beforeWheel = (await state()).scrollTop;
		keys("-l", "\x1b[<64;5;5M".repeat(6));
		await wait(async () => (await state()).scrollTop < beforeWheel, "mouse wheel scroll");
		for (let i = 0; i < 20 && !screen().split("\n")[0].includes("› FIRST"); i++) { keys("PPage"); await sleep(60); }
		await wait(() => screen().split("\n")[0].includes("› FIRST"), "older prompt while reading older response");
		keys("C-End");
		await send("/test-reload");
		await wait(() => screen().includes("Reloaded"), "reload complete");
		await wait(() => screen().split("\n")[0].includes("› SECOND"), "sticky prompt after reload");
		assert.equal(completions().length, 2);
		assert(!screen().includes("[pi-better-ui/worked]"));
		await send("/pin");
		await wait(() => screen().includes("x unpin"), "unpin action");
		keys("x");
		await wait(() => !screen().includes("Pinned · Assistant") && screen().includes("p pin"), "unpin from the list");
		keys("p", "Escape");
		await wait(() => screen().includes("Pinned · Assistant") && !screen().includes("esc close"), "pin again");
		assert.match(screen().split("\n")[0], /Pinned · Assistant +x$/);
		keys("-l", "\x1b[<0;99;1M\x1b[<0;99;1m");
		await wait(() => !screen().includes("Pinned · Assistant"), "close button restores full width");
		assert.equal(entries().filter(entry => entry.type === "custom" && entry.customType === "pi-better-ui/pin").at(-1).data.id, null);
		tmux("resize-window", "-t", "verify", "-x", "40", "-y", "18");
		await wait(() => screen().split("\n")[0].includes("…"), "truncated sticky prompt after resize");
		assert(visibleWidth(screen().split("\n")[0]) <= 40);
		tmux("resize-window", "-t", "verify", "-x", "100", "-y", "32");
		await send("/test-mode regular");
		assert.equal((await state()).mode, "regular");
		await send("/test-mode fullscreen");
		await wait(() => screen().split("\n")[0].includes("› SECOND"), "sticky prompt after mode switch");
		await send("TOOLS run a command");
		await wait(() => existsSync(join(root, "started-TOOLS")), "tool run");
		await complete("TOOLS", 3);
		assert(completions()[2].data.durationMs >= 1000);
		await send("ABORT stop this request");
		await wait(() => existsSync(join(root, "started-ABORT")), "abortable response");
		keys("Escape");
		await wait(() => completions().length === 4, "interrupted run timing");
		if (order !== "alone") {
			await send("FORCE wait for queued input");
			await wait(() => existsSync(join(root, "started-FORCE")), "force-send source run");
			await send("FORCED queued message");
			keys("Tab");
			await wait(() => screen().includes("force send"), "queue controls beside working indicator");
			keys("M-s");
			await wait(() => existsSync(join(root, "started-FORCED")), "forced queued input");
			assert.equal(completions().length, 5);
			await complete("FORCED", 6);
			await wait(() => screen().split("\n")[0].includes("› FORCED queued message"), "sticky forced prompt");
		}
		const saved = completions();
		await send("/quit");
		await wait(() => tmux("display-message", "-p", "-t", "verify", "#{pane_dead}").trim() === "1", "shutdown");
		const sessionFile = join(root, "sessions", readdirSync(join(root, "sessions")).find(name => name.endsWith(".jsonl")));
		tmux("respawn-pane", "-k", "-t", "verify", "-c", root, `exec ${command} --session ${quote(sessionFile)}`);
		await wait(() => screen().includes(saved.at(-1).data.text), "timing restored after process restart");
		assert.deepEqual(completions(), saved);
		await send("/compact");
		await wait(() => entries().some(entry => entry.type === "compaction"), "compaction summary");
		await send("/test-legacy-timing");
		await send("/test-branch-summary");
		await wait(() => existsSync(join(root, "branch-summarized")), "branch summary");
		const requests = readFileSync(join(root, "requests.jsonl"), "utf8");
		assert(requests.split("\n").filter(line => line.includes("You are a context summarization assistant.")).length >= 2);
		assert(!requests.includes("Worked for"));
		assert(!requests.includes("pi-better-ui/pin"));
		keys("C-u");
		await send("/quit");
		await wait(() => tmux("display-message", "-p", "-t", "verify", "#{pane_dead}").trim() === "1", "final shutdown");
		console.log(`${mode}, ${order}: UI, resume, normal requests, compaction, and branch summaries passed.`);
	} catch (error) {
		if (existsSync(join(root, "requests.jsonl"))) console.error(readFileSync(join(root, "requests.jsonl"), "utf8").trim().split("\n").at(-1)?.slice(0, 2000));
		if (existsSync(join(root, "ui-state.json"))) console.error(readFileSync(join(root, "ui-state.json"), "utf8"));
		if (started) console.error(tmux("capture-pane", "-t", "verify", "-p", "-S", "-65"));
		throw error;
	} finally {
		if (started) spawnSync("tmux", ["-L", socket, "kill-server"]);
		rmSync(root, { recursive: true, force: true });
	}
}

await run("fullscreen", "alone");
await run("regular", "alone");
await run("fullscreen", "first");
await run("fullscreen", "last");
