# AGENTS.md

How to work on this repository, for people and coding agents.
Follow it for every change, and use it as the template for every new extension so all extensions look and behave the same.

## Repository

```text
packages/
  pi-background/
  pi-better-ui/
  pi-change-dir/
  pi-chat-template-kwargs/
  pi-permissions/
  pi-queue-message/
  pi-subagent/
  pi-web-search/
test/helpers.mjs
install.sh
package.json
package-lock.json
tsconfig.base.json
```

Each directory under `packages/` is an independent npm package published as `@steveimm/<directory>`.
The root package is private and only holds shared development tools, compiler settings, and test helpers.
Pi loads the TypeScript entry points directly, so there is no build step.
Keep extensions self-contained: no relative imports into sibling packages.
When two extensions must cooperate, use Pi's event bus or a value on `globalThis` keyed by `Symbol.for("@steveimm/<package>/<name>")`, and handle the other extension being absent.

## Development

```bash
npm ci
npm run check
npm test
```

Check or try one extension:

```bash
npm run check --workspace=packages/<package>
npm test --workspace=packages/<package>
pi -e ./packages/<package>
```

Add `--no-extensions` to the `pi` command to load only that extension.
Keep one root lockfile and change dependencies only with the npm CLI, for example `npm install -D -E <dependency>@<version> --workspace=packages/<package>`.
Pin `devDependencies` to exact versions.

## Code style

- TypeScript with tabs, double quotes, `node:` builtin specifiers, and `.js` specifiers for relative imports.
- `import type { … }` when every import is a type, and inline `type` when mixed.
- Aim for lines up to 140 columns. Long prompt or description strings may exceed it.
- Comments only explain why, in at most two lines. One-line `/** … */` comments describe exported or non-obvious members.
- Module-level constants use `UPPER_SNAKE_CASE`.
- `index.ts` wires the extension. Put each feature in its own module, such as `registerTiming(pi)` or a manager class.
- No `as any`. Avoid Pi's private APIs. When one is unavoidable, check for it at runtime, fail with a clear message, and comment why.
- Do not duplicate code within a package. Small helpers may be repeated across packages, since packages cannot import each other.

## Pi integration

- Check `ctx.mode === "tui"` before using `ctx.ui.custom`, widgets, terminal input handlers, or editor and footer changes.
- Check `ctx.hasUI` for built-in dialogs (`select`, `confirm`, `input`), which also work in RPC mode.
- A TUI-only command run in another mode reports `/<command> requires TUI mode.` at the error level.
- Create state in `session_start` and undo everything in `session_shutdown`: timers, input handlers, widgets, patches, and running work. Call `unref()` on timers.
- Name custom message types, entry types, widget keys, and status keys after the package directory, such as `pi-subagent` or `pi-better-ui/pin`. Name event channels `<package>:<event>`.
- Store user settings in `join(getAgentDir(), "<name>.json")`, and treat a missing file as the defaults.
- Send results that arrive later to the agent with `pi.sendMessage({ customType: "<package>", content, display: true, details }, { triggerTurn: true, deliverAs: "followUp" })`.
  Send only while `ctx.isIdle()`, retry on `agent_settled`, batch results that are ready together into one message, and register a message renderer for the custom type.
  The renderer draws one line per result, such as `✓ Subagent fix tests completed · 42s` or `✗ Background process build failed · exit 1`, and shows details behind the same `│` bar when expanded.

## Tools

- Names are `snake_case` with a feature prefix, such as `bg_process` or `web_fetch`. Labels are short sentence-case noun phrases, such as "Background process".
- The description's first line says what the tool does. Tools with several actions list them under `Actions:`. Say how and when results arrive, and state what the model must not do, such as "Do not poll or wait for it."
- Every parameter has a description that ends with a period. Write defaults as "Defaults to 5."
- Tools that return data reply with JSON text, `structuredContent`, and an `outputSchema`. Other tools reply with one prose sentence.
- Throw an `Error` with a full sentence for misuse, such as a missing argument. When failures are expected results, as network errors are for pi-web-search, return `{ error: { code, message } }` with `isError` so codemode scripts can handle them.
- Tool rows follow [pi-better-ui](packages/pi-better-ui/README.md#tool-rows): no background, a status icon, the call line, and the output below it behind a `│` bar that ends in `╰`.
  A tool that draws its own call line sets `renderShell: "self"`, starts the line with the status icon, and pads it by `context.outputPad`.
  Its output goes below, behind a dim `│` in the icon's column, with `╰` on the row's last line.
  The last line is a status line, not output: the duration, then notes that other extensions send for the call, such as `Took 0.0s · approved by user`.

## UI style

### Text

- Use sentence case and plain words. Write "Pi" for the product and `pi` only for the command. Write "codemode" and "follow-up".
- Notifications that are full sentences end with a period. Messages that end with a path, ID, JSON, or other value have no period, such as `Moved command to the background: process-1` or `Permissions: auto`.
- Notification levels: info for results, warning for partial success or a blocked precondition, error for failures and unsupported modes.
- Command and shortcut descriptions are one imperative phrase without a trailing period, such as "List and stop background processes and watchers".
- Put titles in double quotes in plain text, such as `Subagent "fix tests"`, and in bold in TUI rows.
- Separate fields in rows, hints, and status text with ` · `. Truncate with `…`. Pi's own tool rows keep Pi's `...`.

### Colors and icons

| Theme color | Use |
| --- | --- |
| `accent` | Dialog titles, list cursors, running items, the viewed item |
| `dim` | Secondary text, hint actions, dividers, waiting items |
| `muted` | Field labels and input box status text |
| `success`, `error`, `warning` | Done, failed, and stopped items, error text, notices |
| `border` | Dialog frames |
| `text` in bold | Keys in hints |
| `toolTitle`, `toolOutput` | Tool call lines and tool output |
| `toolSuccessBg`, `toolErrorBg` | Backgrounds of added and removed lines in diffs |

| Icon | Color | Meaning |
| --- | --- | --- |
| `○` | `dim` | Waiting, queued, off, or not viewed |
| `●` | `accent` | Running, on, or viewed |
| `✓` | `success` | Done |
| `✗` | `error` | Failed |
| `■` | `warning` | Stopped |

Lists below the input box mark the selected row with an `accent` `›`. Dialog lists use `SelectList` with `getSelectListTheme()`, which draws `→`.

### Dialogs

Open dialogs with `ctx.ui.custom`, inline unless they must sit over the chat, as `/pin` does.
Draw them inside a rounded frame with an `accent` bold title, the body, a `dim` divider, an optional `warning` notice, and the hint line:

```ts
function frame(lines: readonly string[], width: number, theme: Theme): string[] {
	const inner = Math.max(1, width - 4);
	const border = (text: string) => theme.fg("border", text);
	return [
		border(`╭${"─".repeat(Math.max(0, width - 2))}╮`),
		...lines.map(line => `${border("│")} ${truncateToWidth(line, inner, "…", true)} ${border("│")}`),
		border(`╰${"─".repeat(Math.max(0, width - 2))}╯`),
	];
}
```

Render the body at `width - 4`, set `capturesViewportInput: true`, and let **Esc** close the dialog or go back one level.
Show at most 10 list rows unless the dialog sizes itself to the terminal.
Empty states are one plain sentence, such as "No active background tasks."

### Key hints

```ts
const hint = (key: string, action: string) => theme.style(key, { fg: "text", bold: true }) + theme.fg("dim", ` ${action}`);
const hints = [hint("↑/↓", "select"), hint("enter", "view"), hint("esc", "close")].join(" · ");
```

- Key names are lowercase: `↑/↓`, `enter`, `esc`, `tab`, `space`, `shift+enter`, `alt+b`, and single letters.
- Actions are short verbs without "to", such as `select`, `view`, `stop`, `close`, `back`. Check hint lines with `assertKeyHints` from `test/helpers.mjs`.
- Use the same verb in hints, feedback, and the README, such as `x stop` and "Process stopped."
- Show `alt` shortcuts with `rawKeyHint` so macOS shows `option`.
- Hints placed inside Pi's own rows, such as tool output, use Pi's `keyHint` or `rawKeyHint` styling so they match Pi's hints.

### Input box status

Show short extension state in the input box border through pi-better-ui instead of `ctx.ui.setStatus`:

```ts
pi.events.emit("pi-better-ui:input-status", { key: "<package>", text: "auto mode" });
```

Keep the text short and lowercase, and emit without `text` to remove it.

### Tool call notes

Add short facts about a tool call, such as how it was approved, to its status line through pi-better-ui:

```ts
pi.events.emit("pi-better-ui:tool-note", { toolCallId: event.toolCallId, key: "<package>", text: "approved by user" });
```

Keep the text short and lowercase, and use the words "approved" and "rejected" for decisions.

### Lists below the input box

Follow pi-subagent's session list: a `belowEditor` widget that **Down** enters from the end of the editor's last line.
Give the editor the key first and take it only when the editor's display does not change.
**Up** on the first row returns to the editor, and **Down** past the last row hands the key back to the editor so components below, such as pi-background's task counter, can take focus.

## Tests

- Write tests after the behavior is agreed, since early tests break while the design changes.
- Unit tests live in `test/*.test.mjs` and run with `node --test`. Import TypeScript modules directly when they have no relative `.js` imports, parameter properties, or enums, which Node's type stripping rejects, and load others with `jiti`.
- Terminal tests live in `test/terminal.mjs`. They run Pi's `dist/bundle/cli.js` in a private tmux server with `--offline` and fixtures under `test/fixtures/`, in both regular and fullscreen modes.
- Shared helpers in `test/helpers.mjs` provide `until` and `assertKeyHints`.
- Declare every package a test imports in the extension's `devDependencies`.

## README

Every extension README uses this outline:

````markdown
# @steveimm/pi-<name>

A [Pi](https://github.com/earendil-works/pi) extension that <does something>.

## Install

```bash
pi install npm:@steveimm/pi-<name>
```

Requires Pi 1.10.0 or later.

## <Feature sections>

## Development

From the repository root:

```bash
npm run check --workspace=packages/pi-<name>
npm test --workspace=packages/pi-<name>
pi -e ./packages/pi-<name>
```

## License

MIT
````

- Write one sentence per line, in the present tense, addressing the reader as "you".
- Write keys in bold title case, such as **Alt+B**, **Ctrl+O**, **Enter**, **Esc**, **Tab**, **Space**, **Up**/**Down**, and single letters in bold lowercase, such as **x**.
- Show on-screen text exactly as it appears, in code spans or `text` blocks.
- Describe keys in a `| Key | Action |` table.

## Add an extension

1. Create the package with `npm init -y --workspace=packages/pi-<name>`.
2. Set `name` to `@steveimm/pi-<name>`, `version` to `0.1.0`, `"type": "module"`, and `"license": "MIT"`.
3. Add `index.ts`, a README that follows the outline above, and a copy of the root `LICENSE`.
4. Add `"keywords": ["pi-package"]`, `"pi": { "extensions": ["./index.ts"] }`, `"files": ["*.ts", "README.md", "LICENSE"]`, and `"publishConfig": { "access": "public" }`.
5. Set `repository` with `"directory": "packages/pi-<name>"`, `homepage`, and `bugs` like the other extensions.
6. Add a `tsconfig.json` with `{ "extends": "../../tsconfig.base.json", "include": ["**/*.ts"] }` and a `check` script running `tsc --noEmit`.
7. Declare the Pi packages the extension imports (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `@earendil-works/pi-ai`, `typebox`) in `peerDependencies` with `"*"`, and in `devDependencies` with exact versions.
8. Add third-party runtime dependencies with `npm install <dependency> --workspace=packages/pi-<name>`.
9. Keep `package.json` keys in this order: `name`, `version`, `description`, `keywords`, `license`, `type`, `repository`, `homepage`, `bugs`, `scripts`, `pi`, `files`, `publishConfig`, `peerDependencies`, `dependencies`, `devDependencies`.
10. Describe the extension in the same words in three places: a sentence in the root README table, its first clause as the `package.json` description, and a short phrase in `SUMMARIES` in `install.sh`. Name the slash command when there is one.
11. Add the directory name, in alphabetical order, to the root README table and to this file's layout, `NAMES` in `install.sh` with its summary at the same position in `SUMMARIES`, and the `package` choices in `.github/workflows/publish.yml`.
12. Run `npm install`, `npm run check`, and `npm test` from the root.

See the [Pi package documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) for manifests and host-provided dependencies.

## Commits and releases

- Use conventional commit messages scoped by package, such as `feat(pi-subagent): …`, `fix(pi-background): …`, or `docs: …`.
- Group related files in one commit, and do not add `Co-Authored-By` trailers.
- Bump a package with `npm version patch --workspace=packages/<package> --no-git-tag-version`, and commit its `package.json` and the lockfile as `chore: release @steveimm/<package>@<version>`.

## Publish an extension

Use the **Publish npm package** workflow in [GitHub Actions](https://github.com/steveimm/pi-ext-collection/actions/workflows/publish.yml).
It publishes one extension from `main`, with an optional version bump.
Other packages keep their own versions and release schedules.

On GitHub, open **Actions → Publish npm package → Run workflow**, or use `gh workflow run publish.yml --ref main -f package=<package> -f version_bump=<choice> -f dry_run=false`:

1. Choose the `main` branch.
2. Select the extension from **Package to publish**.
3. Choose **Version bump**:

   | Choice | Example from `1.2.3` |
   | --- | --- |
   | `none` | Keep `1.2.3`. Use this when the version was already bumped and committed. |
   | `patch` | Publish `1.2.4`. |
   | `minor` | Publish `1.3.0`. |
   | `major` | Publish `2.0.0`. |

4. Leave **Check the package without publishing** selected for a preview, or clear it to publish.

The workflow prepares the selected version, runs type checks and tests for that package plus the release-helper tests, and lists the package contents.
The run summary shows the old and new versions.
Preview runs apply the bump only in the runner's checkout and do not commit, push, or publish.

For a real release with a bump, GitHub Actions commits the selected package's `package.json` and the root lockfile, then pushes to `main` before publishing to npm.
Publishing runs are serialized because they share the root lockfile.
If `main` advances before the version commit is pushed, the push fails and publishing stops. Start a new run from the current `main` in that case.
If npm publishing fails after the bump was pushed, fix the error and start a new run with `none` to retry the unpublished version.
Versions must be stable releases, such as `0.1.1`, and npm rejects versions that were already published.
The **CI** workflow checks and tests all extensions on pull requests and pushes to `main`.
Run the release preparation and Git push tests locally with `npm run test:release`. They use temporary repositories and do not publish.

npm scans new releases before making them available, so a successful publish can take several minutes to appear in the registry.

### Set up a new npm package

Publishing uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/), so GitHub needs no npm token.
The package must exist on npm before its trusted publisher can be configured, so publish the first release locally:

```bash
npm login --auth-type=web
npm run check
npm test
npm pack --workspace=packages/pi-<name> --dry-run
npm publish --workspace=packages/pi-<name> --access public --auth-type=web
```

Then connect the package to the workflow, which needs npm 11.15 or later:

```bash
npx -y npm@11 trust github @steveimm/pi-<name> --file publish.yml --repo steveimm/pi-ext-collection --allow-publish --yes
```

Or open the package's settings on npmjs.com and add a GitHub Actions trusted publisher:

| Field | Value |
| --- | --- |
| Organization or user | `steveimm` |
| Repository | `pi-ext-collection` |
| Workflow filename | `publish.yml` |
| Environment | Leave empty |
| Allowed action | Allow direct publishing with `npm publish` |

Use GitHub Actions for later releases.
See [npm's trust command](https://docs.npmjs.com/cli/commands/npm-trust/) and [GitHub's manual workflow guide](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).
