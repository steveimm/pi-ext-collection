# @steveimm/pi-permissions

A [Pi](https://github.com/earendil-works/pi) extension that controls whether tool calls need approval.
Choose a mode with `/permissions`.

## Install

```bash
pi install npm:@steveimm/pi-permissions
```

Requires Pi 1.10.0 or later.

## Modes

| Mode | Behavior |
| --- | --- |
| **yolo** | Runs every tool call without asking. This is Pi's default behavior and the extension's default mode. |
| **manual** | Asks **Allow** or **Reject** before every tool call except `read`, `grep`, `find`, and `ls`. |
| **auto** | Runs `read`, `grep`, `find`, and `ls` directly and sends every other call to a classifier model. Calls it judges safe run without asking. For the rest, you get the same prompt with the classifier's reason. |

**Reject** blocks the call and stops the run, so you can type what to do instead.
In non-interactive modes, calls that would need approval are blocked.

`/permissions` lists the modes and the auto mode classifier setting.
The choice is saved in `~/.pi/agent/pi-permissions.json` and applies to every session.
With [pi-better-ui](../pi-better-ui/README.md) installed, the current mode appears at the right end of the input box's bottom border.
Each tool call's status line also shows how it was approved:

| Note | When |
| --- | --- |
| `approved as read-only` | `read`, `grep`, `find`, and `ls` in manual and auto mode |
| `approved by classifier` | The classifier judged the call safe. |
| `flagged by classifier, approved by user` | The classifier flagged the call and you allowed it. **Rejected** replaces **approved** when you reject it. |
| `not classified, approved by user` | The classifier failed or no model was available, and you allowed the call. |
| `approved by user`, `rejected by user` | Your choice in manual mode. |

Yolo mode adds no note.

## Auto mode

The classifier uses the session model unless you pick another model under **Auto mode classifier** in `/permissions`.
It receives:

- Classification rules: actions to allow, actions to block unless your latest message asked for that exact action, and actions to always block, such as sending secrets off the machine.
- Your messages and earlier tool calls from the last 40 messages. Assistant text and tool output are left out, so instructions planted in files, web pages, or command output cannot talk the classifier into allowing a call.
- The pending tool call.

For a call made by a [pi-subagent](../pi-subagent/README.md) subagent, the classifier also gets your messages and tool calls from the main session.
The subagent's task appears as `Main agent task:`, and the rules say it does not authorize anything your own messages do not ask for.

The request uses the `low` thinking level, or the nearest level the model supports.
For OpenAI-compatible chat completion models, it also carries a JSON schema (`response_format`), so servers such as vLLM and OpenAI return a well-formed verdict.
If the server rejects the schema, the request is sent again without it.
Other APIs receive the verdict format through the prompt.
If the classifier fails, takes longer than 30 seconds, or returns no verdict, you get the prompt with a note saying so.

The classification rules and transcript format are adapted from [Qwen Code](https://github.com/QwenLM/qwen-code)'s auto approval mode (Apache-2.0).
Unlike Qwen Code, which rejects a flagged call and lets the agent continue, this extension asks you about it.

## Development

From the repository root:

```bash
npm run check --workspace=packages/pi-permissions
npm test --workspace=packages/pi-permissions
npm run test:terminal --workspace=packages/pi-permissions
pi -e ./packages/pi-permissions
```

Terminal tests require tmux and use a local fixture provider.
They check each mode, read-only tools, approval prompts, rejection, classifier verdicts and failures, and the mode label in pi-better-ui's input box, in fullscreen and regular modes.

## License

MIT
