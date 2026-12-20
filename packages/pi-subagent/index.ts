import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
	DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, getMarkdownTheme, SessionManager, truncateHead, type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { statusOf, SubagentManager, type Status, type Subagent } from "./manager.js";
import { Barred, describe, formatElapsed, icon, pickSubagent, SubagentUi } from "./ui.js";

type Result = { id: string; title: string; status: Status; durationMs?: number; answer: string };
type Details = { results: Result[] };

// Children load the user's extensions, except this one.
const selfDirectory = dirname(fileURLToPath(import.meta.url));

function resultOf(agent: Subagent): Result {
	const outcome = agent.status === "completed" ? agent.answer || "The subagent gave no answer."
		: agent.error ?? (agent.status === "stopped" ? "The user stopped it." : "");
	const { content, truncated } = truncateHead(outcome, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
	const answer = truncated ? `${content}\n\n[The answer was truncated.]` : content;
	const durationMs = agent.startedAt && agent.finishedAt ? agent.finishedAt - agent.startedAt : undefined;
	return { id: agent.id, title: agent.title, status: agent.status, ...(durationMs === undefined ? {} : { durationMs }), answer };
}

export default function (pi: ExtensionAPI) {
	let manager: SubagentManager | undefined;
	let ui: SubagentUi | undefined;
	let isIdle = () => true;
	let pending: Result[] = [];
	let timer: NodeJS.Timeout | undefined;

	// Results that are ready together go out in one message, so they start one turn.
	function deliver() {
		if (!pending.length || !isIdle()) return;
		const results = pending;
		pending = [];
		pi.sendMessage<Details>({
			customType: "pi-subagent",
			content: results.map(result => `Subagent "${result.title}" (${result.id}) ${result.status}.\n\n${result.answer}`).join("\n\n---\n\n"),
			display: true,
			details: { results },
		}, { triggerTurn: true, deliverAs: "followUp" });
	}

	function notify(agent: Subagent) {
		pending.push(resultOf(agent));
		clearTimeout(timer);
		timer = setTimeout(deliver, 100);
		timer.unref();
	}

	pi.on("session_start", (_event, ctx) => {
		clearTimeout(timer);
		pending = [];
		ui?.dispose();
		manager?.dispose();
		isIdle = () => ctx.isIdle();
		manager = new SubagentManager(pi, ctx, selfDirectory, () => ui?.refresh(), notify);
		if (ctx.mode === "tui") ui = new SubagentUi(pi, ctx, manager);
	});

	pi.on("agent_settled", () => deliver());

	// Notes from other extensions, such as pi-permissions' approval, end the tool row like pi-better-ui's rows.
	const notes = new Map<string, Map<string, string>>();
	pi.events.on("pi-better-ui:tool-note", data => {
		const { toolCallId, key, text } = (data ?? {}) as { toolCallId?: unknown; key?: unknown; text?: unknown };
		if (typeof toolCallId !== "string" || typeof key !== "string") return;
		const row = notes.get(toolCallId) ?? new Map<string, string>();
		if (typeof text === "string" && text) row.set(key, text);
		else row.delete(key);
		notes.set(toolCallId, row);
	});

	pi.on("session_shutdown", () => {
		notes.clear();
		clearTimeout(timer);
		pending = [];
		ui?.dispose();
		manager?.dispose();
		ui = undefined;
		manager = undefined;
	});

	pi.on("input", event => {
		if (event.source !== "interactive") return { action: "continue" };
		ui?.open(undefined);
		ui?.dismissFinished();
		return { action: "continue" };
	});

	pi.registerMessageRenderer<Details>("pi-subagent", (message, options, theme) => {
		const results = message.details?.results;
		if (!results) return undefined;
		const box = new Container();
		for (const result of results) {
			const duration = result.durationMs === undefined ? "" : ` · ${formatElapsed(result.durationMs)}`;
			const status = theme.fg("dim", `${result.status}${duration}`);
			box.addChild(new Text(`${icon(theme, result.status)} Subagent ${theme.bold(result.title)} ${status}`, options.outputPad, 0));
			if (options.expanded) box.addChild(new Barred(new Markdown(result.answer, 0, 0, getMarkdownTheme()), options.outputPad, theme));
		}
		return box;
	});

	pi.registerTool({
		name: "subagent",
		label: "Subagent",
		description: `Start a subagent that works on a task in its own session, or stop one.

Actions:
- start: requires title and task. Returns an ID immediately while the subagent runs in the background with the same model and tools.
- stop: requires id and stops the subagent.

The subagent starts with no knowledge of this conversation, so the task must contain everything it needs: the goal, relevant files, and constraints. When it finishes, its final answer arrives in a follow-up turn. You can finish your reply while it runs. Do not poll or wait for it. Up to 4 subagents run at once, and extra ones wait their turn.`,
		promptSnippet: "Delegate a self-contained task to a background subagent.",
		parameters: Type.Object({
			action: Type.Union([Type.Literal("start"), Type.Literal("stop")]),
			title: Type.Optional(Type.String({ minLength: 1, maxLength: 60, description: "For start: a 3 to 5 word title shown to the user." })),
			task: Type.Optional(Type.String({ minLength: 1, description: "For start: the complete task for the subagent." })),
			id: Type.Optional(Type.String({ description: "For stop: the ID returned by start." })),
		}),
		// Drawn like the result line, without the default shell, so it matches pi-better-ui's tool rows.
		renderShell: "self",
		renderCall(args, theme, context) {
			const stop = args.action === "stop";
			const title = (stop && args.id ? manager?.agents.get(args.id)?.title ?? args.id : args.title) || "...";
			const status = context.isError ? `${stop ? "stop" : "start"} failed` : stop ? (context.isPartial ? "stopping" : "stopped")
				: context.isPartial ? "starting" : "started";
			const mark = context.isError ? theme.fg("error", "✗") : !context.isPartial ? theme.fg("success", "✓")
				: context.executionStarted ? theme.fg("accent", "●") : theme.fg("dim", "○");
			return new Text(`${mark} Subagent ${theme.bold(title)} ${theme.fg("dim", status)}`, context.outputPad, 0);
		},
		renderResult(result, options, theme, context) {
			const text = context.isError || options.expanded ? result.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n") : "";
			const note = [...(notes.get(context.toolCallId)?.values() ?? [])].join(" · ");
			const lines = [text && theme.fg(context.isError ? "error" : "toolOutput", text), note && theme.fg("dim", note)].filter(Boolean);
			return lines.length ? new Barred(new Text(lines.join("\n"), 0, 0), context.outputPad, theme) : new Container();
		},
		async execute(_callId, params) {
			if (!manager) throw new Error("No session is active.");
			if (params.action === "stop") {
				if (!params.id) throw new Error("Provide the subagent ID.");
				const agent = manager.stop(params.id, true);
				return { content: [{ type: "text", text: `Stopped subagent "${agent.title}".` }], details: { id: agent.id } };
			}
			if (!params.title || !params.task) throw new Error("Provide a title and a task.");
			const agent = manager.start(params.title, params.task);
			const text = `Started subagent "${agent.title}" with ID ${agent.id}. Its answer will arrive in a follow-up turn.`;
			return { content: [{ type: "text", text }], details: { id: agent.id } };
		},
	});

	pi.registerCommand("agents", {
		description: "List this session's subagents and open a transcript",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") return ctx.ui.notify("/agents requires TUI mode.", "error");
			if (!manager || !ui) return;
			const live = [...manager.agents.values()];
			const directory = manager.directory;
			const saved = (directory ? await SessionManager.list(ctx.cwd, directory) : []).filter(info => !manager?.agents.has(info.id));
			const labels = [
				...live.map(agent => `${agent.title} · ${describe(agent)}`),
				...saved.map(info => `${info.name ?? info.firstMessage} · ${info.modified.toLocaleString()}`),
			];
			if (!labels.length) return ctx.ui.notify("This session has no subagents.", "info");

			const index = await pickSubagent(ctx, labels);
			if (index === undefined) return;
			await manager.loadRenderers();
			const info = saved[index - live.length];
			if (!info) return ui.open(live[index]);
			const messages = SessionManager.open(info.path).buildSessionContext().messages;
			ui.open({
				id: info.id, title: info.name ?? info.firstMessage, task: "", status: statusOf(messages), saved: messages,
				startedAt: info.created.getTime(), finishedAt: info.modified.getTime(), controller: new AbortController(),
			});
		},
	});
}
