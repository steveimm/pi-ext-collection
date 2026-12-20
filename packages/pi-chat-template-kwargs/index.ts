import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { canonicalize, isKwargs, loadOverrides, saveOverrides, OVERRIDES_FILE_PATH } from "./kwargs.js";
import { CLEAR_OPTION, showOverrideSelector } from "./selector.js";

export default function (pi: ExtensionAPI) {
	let overrides: Record<string, unknown>[] = [];
	let enabledKeys = new Set<string>();
	let loadError: string | undefined;

	function matchOverride(input: string): Record<string, unknown> | undefined {
		let parsed: unknown;
		try {
			parsed = JSON.parse(input);
		} catch {
			return undefined;
		}
		if (!isKwargs(parsed)) return undefined;
		const key = canonicalize(parsed);
		return overrides.find(override => canonicalize(override) === key);
	}

	function activeKwargs(): Record<string, unknown> | undefined {
		const merged: Record<string, unknown> = {};
		for (const override of overrides) {
			if (!enabledKeys.has(canonicalize(override))) continue;
			Object.assign(merged, override);
		}
		return Object.keys(merged).length === 0 ? undefined : merged;
	}

	// Shown in the input box border by pi-better-ui, like other extensions' state.
	function syncStatus(): void {
		const active = activeKwargs();
		const json = active && JSON.stringify(active);
		const text = json && `ctk: ${json.length > 30 ? `${json.slice(0, 30)}…` : json}`;
		pi.events.emit("pi-better-ui:input-status", { key: "pi-chat-template-kwargs", text });
	}

	// The factory re-runs for every runtime, so the enabled items reset per session and the saved
	// list must be reloaded here instead of only at startup.
	pi.on("session_start", (_event, ctx) => {
		try {
			overrides = loadOverrides();
			loadError = undefined;
		} catch (err) {
			loadError = err instanceof Error ? err.message : String(err);
			ctx.ui.notify(`Failed to load ${OVERRIDES_FILE_PATH}: ${loadError}`, "error");
		}
		syncStatus();
	});

	pi.on("before_provider_request", (event, ctx) => {
		const active = activeKwargs();
		if (!active) return;
		if (ctx.model?.api !== "openai-completions") return;

		const payload = event.payload as Record<string, unknown>;
		const oldKwargs = payload.chat_template_kwargs as Record<string, unknown> | undefined;
		return { ...payload, chat_template_kwargs: { ...oldKwargs, ...active } };
	});

	function createDraft(ctx: ExtensionCommandContext, draft: string): string | undefined {
		let parsed: unknown;
		try {
			parsed = JSON.parse(draft);
		} catch (err) {
			return `Invalid JSON: ${err instanceof Error ? err.message : err}`;
		}
		if (!isKwargs(parsed)) return "The override must be a JSON object.";
		if (overrides.some(override => canonicalize(override) === canonicalize(parsed))) return "This override already exists.";
		try {
			saveOverrides([...overrides, parsed]);
			overrides = loadOverrides();
		} catch (err) {
			return `Could not save the override: ${err instanceof Error ? err.message : String(err)}`;
		}
		ctx.ui.notify(`Saved chat_template_kwargs override ${JSON.stringify(parsed)} to ${OVERRIDES_FILE_PATH}`, "info");
		return undefined;
	}

	function removeOverride(ctx: ExtensionCommandContext, value: string): void {
		const target = matchOverride(value);
		if (!target) return;
		const json = JSON.stringify(target);
		const key = canonicalize(target);
		try {
			saveOverrides(overrides.filter(override => canonicalize(override) !== key));
			overrides = loadOverrides();
		} catch (err) {
			ctx.ui.notify(`Could not delete the override: ${err instanceof Error ? err.message : String(err)}`, "error");
			return;
		}
		enabledKeys.delete(key);
		syncStatus();
		ctx.ui.notify(`Deleted chat_template_kwargs override ${json} from ${OVERRIDES_FILE_PATH}`, "info");
	}

	pi.registerCommand("ctk", {
		description: "Toggle, add, or delete chat_template_kwargs overrides",

		getArgumentCompletions: (prefix) => {
			const items = [...overrides.map(override => JSON.stringify(override)), CLEAR_OPTION]
				.filter(value => value.startsWith(prefix))
				.map(value => value === CLEAR_OPTION ? { value, label: value, description: "Turn off every override" } : { value, label: value });
			return items.length > 0 ? items : null;
		},

		handler: async (args, ctx) => {
			if (loadError) {
				ctx.ui.notify(`Failed to load ${OVERRIDES_FILE_PATH}: ${loadError}`, "error");
				return;
			}

			const arg = args.trim() || undefined;
			if (arg === undefined) {
				if (ctx.mode !== "tui") {
					const active = activeKwargs();
					ctx.ui.notify(active
						? `Active chat_template_kwargs: ${JSON.stringify(active)}. Toggling requires TUI mode. Use /ctk <override> or /ctk off.`
						: `No active chat_template_kwargs override. Toggling requires TUI mode. Use /ctk <override> to set one.`,
						"info");
					return;
				}
				await showOverrideSelector(ctx, {
					getItems: () => overrides.map(override => {
						const value = JSON.stringify(override);
						return { value, label: value, on: enabledKeys.has(canonicalize(override)) };
					}),
					getPreview: () => JSON.stringify(activeKwargs() ?? {}),
					toggle: value => {
						const match = matchOverride(value);
						if (!match) return;
						const key = canonicalize(match);
						if (enabledKeys.has(key)) enabledKeys.delete(key);
						else enabledKeys.add(key);
					},
					validateDraft: draft => createDraft(ctx, draft),
					remove: value => removeOverride(ctx, value),
				});
				syncStatus();
				return;
			}

			if (arg === CLEAR_OPTION) {
				enabledKeys.clear();
				syncStatus();
				ctx.ui.notify("Turned off every chat_template_kwargs override.", "info");
				return;
			}

			const match = matchOverride(arg);
			if (!match) {
				ctx.ui.notify(`Unknown override: ${arg}`, "error");
				return;
			}
			enabledKeys = new Set([canonicalize(match)]);
			syncStatus();
			ctx.ui.notify(`Turned on chat_template_kwargs override ${JSON.stringify(match)}`, "info");
		},
	});
}
