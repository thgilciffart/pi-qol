# Bundle settings reference

`/qol` turns the bundled features on and off. All features except [autocomplete](../README.md#autocomplete) and Rich Markdown start on.

## Feature IDs

| Tab | Feature IDs |
| --- | --- |
| Threads | `threads`, `auto-name`, `navigator`, `trim`, `ephemeral` |
| Agent | `goal`, `tasks`, `continue`, `thinking`, `ask-questions`, `autocomplete` |
| Display | `preview`, `status-line`, `code-blocks`, `metrics`, `working-timer`, `latex`, `markdown` |
| Tools | `export`, `plugins`, [`modern-tools`](../README.md#prefer-modern-tools) |

A disabled feature loses its commands, tools, and shortcuts at the next reload. Its saved settings stay on disk. `/qol` itself cannot be disabled.

## Commands

| Command | Effect |
| --- | --- |
| `/qol` | Opens the editor. |
| `/qol status` | Shows saved feature states and the settings path. |
| `/qol on <feature>` | Turns a feature on. `enable` also works. |
| `/qol off <feature>` | Turns a feature off. `disable` also works. |
| `/qol on domain:<tab>` | Turns on every feature in a tab. |
| `/qol off domain:<tab>` | Turns off every feature in a tab. |
| `/qol reset` | Restores the defaults, including autocomplete and Rich Markdown off. |

`threads` is the Thread pickers feature. `domain:threads` is the whole Threads tab.

Saving reloads Pi. If Pi is busy, run `/reload` yourself later.

## Editor keys

| Key | Effect |
| --- | --- |
| Tab, Right | Next tab. |
| Shift+Tab, Left | Previous tab. |
| Up, Down | Select a row. |
| Home, End | First or last row. |
| Page Up, Page Down | Move one page. |
| Space, Enter | Toggle a feature. |
| Ctrl+E | Edit the selected feature’s settings when marked `^E`. |
| `s`, Ctrl+S | Save. |
| Escape | Close. Press it again to discard unsaved changes. |
| Ctrl+C | Discard changes and close. |

Feature settings save independently. Turn a disabled feature on and save to load its editor.

## Storage

Settings live in `~/.pi/agent/pi-qol/qol.json`:

```json
{
	"version": 1,
	"features": {
		"auto-name": false,
		"metrics": false
	}
}
```

A missing feature key uses its default. Enabling the whole Agent tab also enables autocomplete and its extra model requests. An invalid file shows a warning and pi-qol uses defaults. Saving or `/qol reset` first copies the invalid file to `qol.json.invalid-<timestamp>`.
