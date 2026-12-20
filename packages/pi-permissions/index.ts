import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type ToolCallEvent, type ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { classify } from "./classifier.js";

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
		saved = JSON.parse(readFileSync(settingsPath(), "utf8"));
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
	function save(next: Settings) {
		settings = next;
		writeFileSync(settingsPath(), `${JSON.stringify(settings, null, 2)}\n`);
		showStatus();
	}

	async function ask(event: ToolCallEvent, ctx: ExtensionContext, note?: string): Promise<ToolCallEventResult | undefined> {
		if (!ctx.hasUI) return { block: true, reason: "pi-permissions blocked this tool call because no one is available to approve it." };
		const title = [`Allow ${event.toolName}?`, "", describeCall(event), ...(note ? ["", note] : [])].join("\n");
		const choice = await ctx.ui.select(title, ["Allow", "Reject"], { blockedKind: "permission", ...(ctx.signal ? { signal: ctx.signal } : {}) });
		return choice === "Allow" ? undefined : { block: true, reason: "The user rejected this tool call.", terminate: true };
	}

	pi.on("session_start", () => {
		settings = loadSettings();
		showStatus();
	});

	pi.on("tool_call", async (event, ctx) => {
		if (settings.mode === "yolo" || READ_ONLY_TOOLS.has(event.toolName)) return;
		if (settings.mode === "manual") return ask(event, ctx);

		const { classifier } = settings;
		const model = (classifier && ctx.modelRegistry.find(classifier.provider, classifier.id)) ?? ctx.model;
		let note: string | undefined;
		try {
			note = model ? await classify(ctx, model, event) : "Auto mode has no model to classify this call.";
		} catch {
			return { block: true, reason: "Operation aborted" };
		}
		return note === undefined ? undefined : ask(event, ctx, note);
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
				save({ ...settings, mode });
				ctx.ui.notify(`Permissions: ${mode}`, "info");
				return;
			}

			const available = ctx.modelRegistry.getAvailable();
			const picked = await ctx.ui.select("Auto mode classifier", ["Session model", ...available.map(model => `${model.provider}/${model.id}`)]);
			if (!picked) return;
			const model = available.find(candidate => `${candidate.provider}/${candidate.id}` === picked);
			save(model ? { mode: settings.mode, classifier: { provider: model.provider, id: model.id } } : { mode: settings.mode });
			ctx.ui.notify(`Auto mode classifier: ${picked}`, "info");
		},
	});
}
