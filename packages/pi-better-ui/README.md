# @steveimm/pi-better-ui

A [Pi](https://github.com/earendil-works/pi) extension that adds message pinning, sticky user prompts, response timing, compact tool rows, and an input box status.

## Install

```bash
pi install npm:@steveimm/pi-better-ui
```

Requires Pi 1.10.0 or later.

## Pin messages

`/pin` opens a bordered list of user and assistant messages from the current conversation branch, newest first.
It includes earlier messages that have been compacted out of the model's context.
The list opens on the pinned message, if there is one.

| Key | Action |
| --- | --- |
| **Up**/**Down** | Select a message. |
| **Page Up**/**Page Down** | Move through the list by a page. |
| **p** | Pin the selected message. |
| **x** | Unpin the selected message when it is the pinned one. |
| **Esc**/**Ctrl+C** | Close the list. |

The list stays open after **p** and **x**.
Its hints show `x unpin` on the pinned message and `p pin` on the others.
Pinning requires fullscreen mode.
The chat uses two-thirds of the window and the pinned message uses one-third on the right, separated by a vertical line.
You can keep chatting while the message stays visible and use the mouse wheel over the pinned pane to scroll it.
Pinning another message replaces the current pin.
Click the **x** at the top right of the pinned pane, or open `/pin` and press **x**, to restore the full-width chat.

The pin is saved as UI-only session metadata and survives reloads and resumes.
It does not add message content to model requests or summaries.
In regular mode, the list opens but **p** reports that fullscreen mode is required.
The extension does not change the selected mode automatically.

## Sticky prompts

In fullscreen mode, the user prompt associated with the top visible response stays in a row at the top of the viewport.
Scrolling into an older response shows its prompt.
The row disappears when that prompt is visible in the transcript.
Long prompts are shortened to one line.

The pinned row is separate from transcript content, so it does not add messages or duplicate text in transcript searches.
The extension respects Pi's selected TUI mode and does not switch to fullscreen automatically.
Sticky prompts are unavailable in regular mode, where the terminal controls scrollback.

## Input box status

Other extensions can show short text at the right end of the input box's bottom border by emitting on Pi's event bus:

```ts
pi.events.emit("pi-better-ui:input-status", { key: "my-extension", text: "auto mode" });
```

Emit again with the same key to change the text, or without `text` to remove it.
Texts from several extensions are joined with ` · `.
The text is hidden when the window is too narrow to fit it.
[pi-permissions](../pi-permissions/README.md) shows its mode this way, and [pi-chat-template-kwargs](../pi-chat-template-kwargs/README.md) shows its active overrides.

## Response navigation

In fullscreen mode, **Ctrl+Alt+Up** jumps to the previous assistant response and **Ctrl+Alt+Down** jumps to the next.
On macOS, use **Ctrl+Option+Up** and **Ctrl+Option+Down**.
The shortcuts scroll the main chat to assistant text, skipping user messages, tool output, and thinking-only entries.
Your input draft and pinned message are preserved.

## Response timing

The native loading animation shows elapsed time beside its label, followed by the number of tokens the model has generated:

```text
Working · 15s · 1.2k tokens
```

Like the duration, the token count covers the whole run and adds up every model response, including those between tool calls.
While a response streams, its tokens are estimated from its text, thinking, and tool calls.
When the response ends, the estimate is replaced by the output tokens reported by the provider.
Counts of 1,000 or more use k and M, as in Pi's footer.

When the run ends, a line follows the response:

```text
Worked for 15s · 9:15 PM
```

The duration covers the whole run, including model requests, tools, retries, and waiting time.
The timestamp uses the local clock.
Interrupted runs also receive a timing line.
These lines are saved as UI metadata in the session and remain visible after reload or resume.
They are excluded from model requests, compaction, and branch summaries and do not make extra model calls.
Timing messages saved by earlier builds are filtered from those paths while the extension is loaded.
Timing works in fullscreen and regular modes.

## Tool rows

Tool calls are drawn without the colored background.
A status icon starts each row, the tool's output follows behind a dim bar, and a status line closes the row:

```text
● bash npm test
│ PASS src/demo.test.ts
╰ Elapsed 2.0s · approved by user · alt+b send to background

✓ edit src/demo.ts
│ -1 export const answer = 41;
│ +1 export const answer = 42;
╰ Took 0.0s · approved by classifier

✗ read src/missing.ts
│ ENOENT: no such file or directory
╰ Took 0.0s · approved as read-only

✓ bg_process action="start" command="sleep 100" label="long sleep"
│ {
│   "id": "process-1",
│ ... (8 more lines, ctrl+o to expand)
╰ Took 0.0s
```

The status line shows how long the call took, using the tool's own `Elapsed` or `Took` line when it has one, followed by notes from other extensions.
[pi-permissions](../pi-permissions/README.md) adds how the call was approved.
Notes are kept in memory, so rows redrawn after a resume or `/reload` show only the duration.

| Icon | Meaning |
| --- | --- |
| `○` | Waiting to run, for example for approval |
| `●` | Running |
| `✓` | Done |
| `✗` | Failed |

Built-in tools keep Pi's wording and output.
Tools without their own call line show every argument, one per line when expanded with **Ctrl+O**.
Codemode shows its script and nested calls behind the same bar.
Edit's diff shows added lines on a green background and removed lines on a red one, and write's content shows as added lines.
The backgrounds need a terminal with true color, as Pi's own tool backgrounds do.
Tools from other extensions that draw their own call line keep their own look.

Other extensions add a note to a tool call's status line by emitting on Pi's event bus:

```ts
pi.events.emit("pi-better-ui:tool-note", { toolCallId: event.toolCallId, key: "my-extension", text: "approved by user" });
```

Emit again with the same key to change the note, or without `text` to remove it.

## Development

From the repository root:

```bash
npm run check --workspace=packages/pi-better-ui
npm test --workspace=packages/pi-better-ui
npm run test:terminal --workspace=packages/pi-better-ui
pi -e ./packages/pi-better-ui
```

Terminal tests require tmux and use a local fixture provider.
They check the pin list, pinned panes, scrolling, narrow windows, mode changes, reloads, tool execution, interruption, and compatibility with `pi-background` and `pi-queue-message`.
The fullscreen adapter uses Pi's rendered component layout and is verified against Pi 1.10.0.

## License

MIT
