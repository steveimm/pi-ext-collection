# pi-ext-collection

Independently installable [Pi](https://github.com/earendil-works/pi) extensions maintained in one npm workspace repository.
Each directory under `packages/` has its own npm package, version, and dependencies.

## Extensions

| Extension | npm package | Description |
| --- | --- | --- |
| [Background work](packages/pi-background/README.md) | `@steveimm/pi-background` | Run background commands, checks, and reminders. View and stop them with `/bg`. |
| [Better UI](packages/pi-better-ui/README.md) | `@steveimm/pi-better-ui` | Pin messages, keep prompts visible while scrolling, show response timing, draw compact tool rows, and show extension status in the input box. |
| [Change directory](packages/pi-change-dir/README.md) | `@steveimm/pi-change-dir` | Change the working directory with `/cd` and continue the current session. |
| [Chat template kwargs](packages/pi-chat-template-kwargs/README.md) | `@steveimm/pi-chat-template-kwargs` | Override `chat_template_kwargs` during a session with `/ctk`. |
| [Permissions](packages/pi-permissions/README.md) | `@steveimm/pi-permissions` | Choose yolo, manual, or auto approval for tool calls with `/permissions`. |
| [Queue message](packages/pi-queue-message/README.md) | `@steveimm/pi-queue-message` | Toggle queued messages with **Tab**, or interrupt and send them with **Alt+S**. |
| [Subagent](packages/pi-subagent/README.md) | `@steveimm/pi-subagent` | Hand tasks to background subagents and switch between their transcripts. List them with `/agents`. |
| [Web search](packages/pi-web-search/README.md) | `@steveimm/pi-web-search` | Search with Exa and read web pages with cached chunks and text lookup. |

## Install

Install one extension with `pi install npm:@steveimm/<package>`, or several at once with the install script.
It checks for Pi 1.10.0 or later, then shows a checklist of the extensions and runs `pi install` for the ones you pick:

```bash
curl -fsSL https://raw.githubusercontent.com/steveimm/pi-ext-collection/main/install.sh | bash
```

## Development

See [AGENTS.md](AGENTS.md) for the repository layout, development commands, style conventions, and how to add and publish an extension.

## License

MIT
