# pi-better-ui

Message preview and pinning, sticky user prompts, and response timing for Pi 1.10.0 or later.

## Usage

Load the local package from this repository:

```bash
pi -e ./packages/pi-better-ui
```

After publication, install it with:

```bash
pi install npm:@steveimm/pi-better-ui
```

## Peek and pin messages

`/peek` lists user and assistant messages from the current conversation branch, newest first.
It includes earlier messages that have been compacted out of the model's context.

| Key | Action |
| --- | --- |
| **Up / Down** | Select a message in the list, or scroll its preview. |
| **Enter** | Open the selected message. |
| **PageUp / PageDown** | Move through the list or preview by a page. |
| **p** | Pin the previewed message and return to the chat. |
| **x** | Unpin the current message. |
| **esc** | Return from the preview to the list, or close the list. |

Pinning requires fullscreen mode.
The chat uses two-thirds of the window and the pinned message uses one-third on the right, separated by a vertical line.
You can keep chatting while the message stays visible and use the mouse wheel over the pinned pane to scroll it.
Pinning another message replaces the current pin.
Open `/peek` and press **x** to restore the full-width chat.

The pin is saved as UI-only session metadata and survives reloads and resumes.
It does not add message content to model requests or summaries.
The preview also works in regular mode, and the extension does not change the selected mode automatically.

## Sticky prompts

In fullscreen mode, the user prompt associated with the top visible response stays in a row at the top of the viewport.
Scrolling into an older response shows its prompt.
The row disappears when that prompt is visible in the transcript.
Long prompts are shortened to one line.

The pinned row is separate from transcript content, so it does not add messages or duplicate text in transcript searches.
The extension respects Pi's selected TUI mode and does not switch to fullscreen automatically.
Sticky prompts are unavailable in regular mode, where the terminal controls scrollback.

## Response navigation

In fullscreen mode, **Ctrl+Alt+Up** jumps to the previous assistant response and **Ctrl+Alt+Down** jumps to the next.
On macOS, use **Ctrl+Option+Up/Down**.
The shortcuts scroll the main chat to assistant text, skipping user messages, tool output, and thinking-only entries.
Your input draft and pinned message are preserved.

## Response timing

The native loading animation shows elapsed time beside its label, followed by the number of tokens the model has generated:

```text
Working • 15s • 1.2k tokens
```

Like the duration, the token count covers the whole run and adds up every model response, including those between tool calls.
While a response streams, its tokens are estimated from its text, thinking, and tool calls.
When the response ends, the estimate is replaced by the output tokens reported by the provider.
Counts of 1,000 or more use k and M, as in Pi's footer.

When the run ends, a line follows the response:

```text
Worked for 15s • 9:15 PM
```

The duration covers the whole run, including model requests, tools, retries, and waiting time.
The timestamp uses the local clock.
Interrupted runs also receive a timing line.
These lines are saved as UI metadata in the session and remain visible after reload or resume.
They are excluded from model requests, compaction, and branch summaries and do not make extra model calls.
Timing messages saved by earlier builds are filtered from those paths while the extension is loaded.
Timing works in fullscreen and regular modes.

## Development

```bash
npm run check --workspace=packages/pi-better-ui
npm test --workspace=packages/pi-better-ui
npm run test:terminal --workspace=packages/pi-better-ui
```

Terminal tests require tmux and use a local fixture provider.
They check previews, pinned panes, scrolling, narrow windows, mode changes, reloads, tool execution, interruption, and compatibility with `pi-background` and `pi-queue-message`.
The fullscreen adapter uses Pi's rendered component layout and is verified against Pi 1.10.0.
