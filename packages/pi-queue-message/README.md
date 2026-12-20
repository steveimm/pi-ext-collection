# @steveimm/pi-queue-message

A [Pi](https://github.com/earendil-works/pi) extension that switches queued messages between steering and follow-up with **Tab**, or sends them immediately with **Alt+S**.

## Install

```bash
pi install npm:@steveimm/pi-queue-message
```

Requires Pi 1.10.0 or later.

## Usage

| Key | Action |
| --- | --- |
| **Enter** | Submit the draft. While Pi is working, it joins the current queue mode. An empty queue defaults to steering. |
| **Tab**, with empty input | Switch all unsent user messages between steering and follow-up, keeping their order. |
| **Alt+S** | Interrupt the current response or tool calls and send all queued user messages together. The draft stays in the input. |
| **Alt+Up** | Use Pi's native edit-all action to return unsent text to the input, preserving the current draft. |
| **Esc** | Stop the current run and restore unsent steering and follow-up text to the input. |

New messages inherit the queue's mode until it empties.
Once the queued messages are delivered or restored to the input, the mode resets to steering.
**Tab** keeps normal autocomplete behavior while editing text or using an autocomplete menu.
When autocomplete is open, the first **Esc** closes it.
Restored messages are not submitted automatically.

Steering messages are delivered after the current assistant response's tool calls finish, before the next model request.
Follow-ups wait until the agent has no more tool calls or steering messages to process.
Toggling preserves message objects and image attachments, and leaves background notifications in their existing queues.
Messages already being delivered are not moved.

**Alt+S** combines the queued text into one user prompt and includes its image attachments.
It includes messages waiting for compaction and leaves background notifications in their existing queues.
Queued messages that already passed input hooks and template expansion are submitted without processing them again.
New messages entered while cancellation finishes stay queued normally.
Repeated presses during cancellation do not submit the same messages twice.
If submission cannot start, the messages return to the queue.
Pressing **Esc** before submission starts cancels the forced send and restores pending text to the input.
**Alt+S** has no effect when the queue is empty or a dialog or autocomplete menu has focus.

The extension shows a separate hint above the input/working row:

```text
tab toggle steering or follow-up · alt+s force send
```

On macOS, press **Option+S**, and the hint shows `option+s`.
The hint appears when there are unsent messages and the editor has focus.
With a draft in the input, only the force-send hint appears.
Pi's own pending-message text and edit-all hint remain unchanged.
Pi defaults to **Alt+Up** on macOS and Linux and **Alt+Q** on Windows.
This extension keeps Pi's native edit-all behavior and does not register an `/unqueue` command.

## Development

From the repository root:

```bash
npm run check --workspace=packages/pi-queue-message
npm test --workspace=packages/pi-queue-message
pi -e ./packages/pi-queue-message
```

The default tests use Pi's session and queue implementations without model requests.
They cover queue-wide toggling, inherited delivery mode, force send, cancellation, failed submissions, ordering, attachments, notifications, mode reset, and compatibility checks.

The terminal tests require tmux:

```bash
npm run test:terminal --workspace=packages/pi-queue-message
```

They use a local test provider in regular and fullscreen modes, including both load orders with `pi-background`.
They check force send during model generation, commands, codemode, and compaction, along with cancellation before submission, preserved drafts and attachments, and delivery of background notifications.
They also check the hints, normal autocomplete, native edit-all, and **Esc** restoring messages without sending them.

The extension adapts Pi's internal queue and run-preparation methods and observes its pending-message updates because the extension API does not expose these operations.
It targets Pi 1.10.0 and disables its changes if the required structure is unsupported.

## License

MIT
