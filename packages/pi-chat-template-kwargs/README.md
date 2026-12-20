# @steveimm/pi-chat-template-kwargs

A [Pi](https://github.com/earendil-works/pi) extension that overrides the `chat_template_kwargs` request field during a session, without editing model config or restarting.

Use it with self-hosted inference servers such as llama.cpp, vLLM, and SGLang to change chat-template variables like `reasoning_strength` or `enable_thinking`.

> [!NOTE]
> Only models using the `openai-completions` API, which includes llama.cpp, are affected.
> Other providers are left untouched.

## Install

```bash
pi install npm:@steveimm/pi-chat-template-kwargs
```

Requires Pi 1.10.0 or later.

## Usage

Run `/ctk` to open the override list in TUI mode.
It lists your saved overrides, and the highlighted row under the title shows the combination of all enabled items.

| Key | Action |
| --- | --- |
| **Up**/**Down** | Select an override. |
| **Space** | Turn the selected override on or off. |
| **n** | Create an override. Type JSON and press **Enter** to save it, **Shift+Enter** for a new line, or **Esc** to go back. |
| **d** | Delete the selected override after a confirmation. Press **Enter** to delete or **Esc** to go back. |
| **Esc** | Close the list. The enabled combination becomes the active override. |

Invalid or duplicate overrides are rejected with a message.
Enabled overrides are marked `●` and disabled ones `○`.
With nothing enabled, the preview shows `{}` and no override is active.
With [pi-better-ui](../pi-better-ui/README.md), the active override appears in the input box border as `ctk: {...}`.

Pass a previously saved override as an argument to make it the only active one.
Unsaved JSON is rejected as an unknown override; create it first with **n** in the list.
This also works outside TUI mode.

```text
/ctk {"reasoning_strength": "low"}
/ctk off
```

## How it works

The extension handles the `before_provider_request` event, which fires right before each request is sent to the provider, and changes the payload there.

The active override is the merge of all enabled overrides, in list order.
It is applied last and merged key by key into the `chat_template_kwargs` the payload already carries, so it updates matching keys and adds new ones instead of replacing the object.
Later overrides win on conflicting keys.

Enabled overrides are session state.
They reset when the session is replaced (new, resumed, or forked) or when Pi reloads extensions.

Overrides are stored in `~/.pi/agent/chat-template-kwargs.json` as a JSON array of objects, which you can edit directly.
The file is reloaded on every session start, so edits apply without a restart.
Anything other than a JSON array of objects is reported as a load error and blocks `/ctk` until fixed.

Overrides match regardless of key order, so `{"a":1,"b":2}` and `{"b":2,"a":1}` are the same override.

```json
[
	{ "reasoning_strength": "low" },
	{ "enable_thinking": false }
]
```

## Development

From the repository root:

```bash
npm run check --workspace=packages/pi-chat-template-kwargs
npm test --workspace=packages/pi-chat-template-kwargs
pi -e ./packages/pi-chat-template-kwargs
```

## License

MIT
