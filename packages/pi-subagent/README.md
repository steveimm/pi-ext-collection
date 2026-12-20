# @steveimm/pi-subagent

A [Pi](https://github.com/earendil-works/pi) extension that lets the agent hand tasks to subagents.
Each subagent runs in the background in its own session, and you can switch between the main session and any subagent's transcript.

## Install

```bash
pi install npm:@steveimm/pi-subagent
```

Requires Pi 1.10.0 or later.

## How it works

The agent gets a `subagent` tool with two actions:

| Action | Fields | Behavior |
| --- | --- | --- |
| `start` | `title`, `task` | Starts a subagent and returns its ID right away. |
| `stop` | `id` | Stops the subagent. |

A subagent starts with the default Pi system prompt and the task as its first user message, then works until it finishes.
It knows nothing about the main conversation, so the task has to contain everything it needs.
It uses the main session's current model and thinking level, and the main session's active tools except `subagent`, `bg_process`, and `bg_watch`.
Subagents cannot start subagents.

Subagents run in the same Pi process and load your installed extensions, except this one.
Project extensions and settings load only when the project is trusted.
Extensions loaded with `-e` on the command line do not load in subagents.

Up to 4 subagents run at once. Extra ones wait their turn.
When subagents finish, their final answers arrive in one message that starts a new turn once the main agent is idle.
The main agent can finish its reply while subagents run.
Answers longer than 2000 lines or 50 KB are cut.

## Switching views

While the session has subagents, a list appears below the input box:

```text
  ● Main session
› ○ fix flaky tests · running 1m 3s · 2.4k tokens
  ○ review the diff · completed 42s · 860 tokens
```

The filled bullet marks the session on screen.
The token count is what the subagent has generated so far.

| Key | Action |
| --- | --- |
| **Down**, at the end of the input box's last line | Move into the list. Text in the input box stays. |
| **Up**/**Down** | Select an entry. **Up** on **Main session** returns to the input box. **Down** past the last subagent moves on to the background task counter of [pi-background](../pi-background/README.md), when it shows one. |
| **Enter** | Show the selected transcript, or return to the main session. |
| **x** | Stop the selected subagent. |

A subagent's transcript takes the main chat's place, rendered and scrolled the same way, and updates while the subagent works.
The input box still talks to the main agent.
Sending a message returns to the main session.
Other keys typed in the list go to the input box.

Finished subagents leave the list when you send your next message.
`/agents` lists every subagent of the current session, including earlier ones, and opens any transcript.
Its hint line reads `↑/↓ select · enter view · esc close`.
The list and `/agents` need TUI mode.

## Saved transcripts

Subagent sessions are saved in a folder named after the main session, next to the main session file, such as `~/.pi/agent/sessions/<project>/<session-id>/`.
`/resume` does not list them, and `/agents` still finds them after you resume the main session.
Sessions started without a session file keep subagent transcripts in memory only.
The footer's token and cost totals include subagent usage.

## Permissions

Dialogs from a subagent's extensions appear in your session with the subagent's title on the first line.
With [pi-permissions](../pi-permissions/README.md), subagents use the same mode as the main session.
In auto mode, the classifier sees your messages from the main session and the subagent's task marked as written by the main agent, so the task alone does not count as your approval.
Starting a subagent is a tool call too, so manual and auto mode check it.

## Development

From the repository root:

```bash
npm run check --workspace=packages/pi-subagent
pi -e ./packages/pi-subagent
```

## License

MIT
