# Automatic naming reference

After the first message in a new, unnamed thread, Pi asks a model for a short title. It tries once per thread.

## Defaults

| Setting | Default |
| --- | --- |
| Enabled | On |
| Model | The chat model |
| Effort | Off |
| Prompt | A 3 to 7 word title in your language |

The request is separate from the chat. It sends only the first message's text, up to 12,000 characters. It does not change the chat model or call tools.

## Commands

`/auto-name` opens the settings menu. Escape goes back or closes.

| Command | Behavior |
| --- | --- |
| `/auto-name status` | Shows the settings. |
| `/auto-name on` | Turns naming on. |
| `/auto-name off` | Turns naming off. |
| `/auto-name model` | Opens the model picker. Type to search. Tab switches between All and Scoped. |
| `/auto-name model provider/model-id` | Uses this model. |
| `/auto-name model current` | Uses the chat model. |
| `/auto-name effort` | Opens the effort picker. |
| `/auto-name effort <level>` | Sets `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, or `max`. |
| `/auto-name prompt` | Opens the prompt editor. |
| `/auto-name prompt <text>` | Sets the prompt. The first message is sent separately. |
| `/auto-name prompt default` | Restores the default prompt. |
| `/auto-name now` | Renames the current thread from its first message, even when naming is off. |
| `/auto-name reset` | Restores all defaults. |

## Behavior

Settings live in `~/.pi/agent/pi-qol/auto-name.json`.

- Existing, resumed, and forked threads are not renamed. Use `/auto-name now`.
- A name you set yourself wins.
- Switching sessions, reloading, or moving in the tree cancels a pending request.
- Names are one line, up to 80 characters.
- A failed request shows a warning and does not retry. Requests time out after 60 seconds.
