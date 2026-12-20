import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	getAgentDir, type ExtensionAPI, type ExtensionContext, type ToolCallEvent, type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { classify, type Verdict } from "./classifier.js";

type Mode = "yolo" | "manual" | "auto";
type Settings = { mode: Mode; classifier?: { provider: string; id: string } };

const MODES: Record<Mode, string> = {
	yolo: "run every tool call without asking",
	manual: "ask before tool calls that can change things",
	auto: "a model approves safe calls and asks about the rest",
};
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const settingsPath = () => join(getAgentDir(), "pi-permissions.json");

function loadSettings(): Settings {
	let saved: Partial<Settings> = {};
	try {
		const parsed: unknown = JSON.parse(readFileSync(settingsPath(), "utf8"));
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) saved = parsed as Partial<Settings>;
	} catch {
		// A missing or unreadable file means the defaults.
	}
	const mode = saved.mode && Object.hasOwn(MODES, saved.mode) ? saved.mode : "yolo";
	const { provider, id } = saved.classifier ?? {};
	return typeof provider === "string" && typeof id === "string" ? { mode, classifier: { provider, id } } : { mode };
}

function describeCall(event: ToolCallEvent): string {
	const input = event.input as Record<string, unknown>;
	const text = typeof input.command === "string" ? `$ ${input.command}` : JSON.stringify(input, null, 2);
	return text.length > 1000 ? `${text.slice(0, 1000)}…` : text;
}

export default function (pi: ExtensionAPI) {
	let settings = loadSettings();

	// pi-better-ui shows this in the input box's bottom border.
	const showStatus = () => pi.events.emit("pi-better-ui:input-status", { key: "pi-permissions", text: `${settings.mode} mode` });
	function save(next: Settings, ctx: ExtensionContext): boolean {
		try {
			const path = settingsPath();
			const temporary = `${path}.tmp-${process.pid}`;
			writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
			renameSync(temporary, path);
		} catch (error) {
			ctx.ui.notify(`Could not save permissions: ${error instanceof Error ? error.message : String(error)}`, "error");
			return false;
		}
		settings = next;
		showStatus();
		return true;
	}

	// pi-better-ui shows the decision on the tool call's row.
	const decided = (event: ToolCallEvent, text: string) => pi.events.emit("pi-better-ui:tool-note", { toolCallId: event.toolCallId, key: "pi-permissions", text });

	async function ask(event: ToolCallEvent, ctx: ExtensionContext, verdict?: Verdict): Promise<ToolCallEventResult | undefined> {
		const label = verdict ? (verdict.flagged ? "flagged by classifier, " : "not classified, ") : "";
		if (!ctx.hasUI) {
			decided(event, `${label}rejected, no user to approve`);
			return { block: true, reason: "pi-permissions blocked this tool call because no one is available to approve it." };
		}
		const title = [`Allow ${event.toolName}?`, "", describeCall(event), ...(verdict ? ["", verdict.note] : [])].join("\n");
		const choice = await ctx.ui.select(title, ["Allow", "Reject"], { blockedKind: "permission", ...(ctx.signal ? { signal: ctx.signal } : {}) });
		decided(event, `${label}${choice === "Allow" ? "approved" : "rejected"} by user`);
		return choice === "Allow" ? undefined : { block: true, reason: "The user rejected this tool call.", terminate: true };
	}

	pi.on("session_start", () => {
		settings = loadSettings();
		showStatus();
	});

	pi.on("tool_call", async (event, ctx) => {
		if (settings.mode === "yolo") return;
		if (READ_ONLY_TOOLS.has(event.toolName)) return void decided(event, "approved as read-only");
		if (settings.mode === "manual") return ask(event, ctx);

		const { classifier } = settings;
		const model = (classifier && ctx.modelRegistry.find(classifier.provider, classifier.id)) ?? ctx.model;
		let verdict: Verdict | undefined;
		try {
			verdict = model ? await classify(ctx, model, event) : { flagged: false, note: "Auto mode has no model to classify this call." };
		} catch {
			return { block: true, reason: "Operation aborted" };
		}
		if (verdict) return ask(event, ctx, verdict);
		decided(event, "approved by classifier");
		return undefined;
	});

	pi.registerCommand("permissions", {
		description: "Choose yolo, manual, or auto approval for tool calls",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			const current = settings.classifier ? `${settings.classifier.provider}/${settings.classifier.id}` : "Session model";
			const options = (Object.keys(MODES) as Mode[]).map(mode => `${mode}: ${MODES[mode]}${mode === settings.mode ? " (current)" : ""}`);
			const choice = await ctx.ui.select("Permissions", [...options, `Auto mode classifier: ${current}`]);
			if (!choice) return;

			const mode = (Object.keys(MODES) as Mode[]).find(name => choice.startsWith(`${name}:`));
			if (mode) {
				if (save({ ...settings, mode }, ctx)) ctx.ui.notify(`Permissions: ${mode}`, "info");
				return;
			}

			const available = ctx.modelRegistry.getAvailable();
			const picked = await ctx.ui.select("Auto mode classifier", ["Session model", ...available.map(model => `${model.provider}/${model.id}`)]);
			if (!picked) return;
			const model = available.find(candidate => `${candidate.provider}/${candidate.id}` === picked);
			const next: Settings = model
				? { mode: settings.mode, classifier: { provider: model.provider, id: model.id } }
				: { mode: settings.mode };
			if (save(next, ctx)) ctx.ui.notify(`Auto mode classifier: ${picked}`, "info");
		},
	});
}
