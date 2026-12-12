# Status line reference

pi-qol replaces Pi's footer with a status line you can arrange. It also shows status text from other plugins. It runs only in the terminal UI.

## Commands

| Command | Behavior |
| --- | --- |
| `/statusline` | Opens the editor. |
| `/statusline on` | Uses the pi-qol footer. |
| `/statusline off` | Restores Pi's footer. |
| `/statusline reset` | Restores defaults. |
| `/statusline status` | Shows the settings and their file path. |
| `/statusline colorful` | Many colours. This is the default. `colourful` also works. |
| `/statusline theme` | Fewer colours from the theme. |
| `/statusline mono` | No colour. |

`/statusline color <mode>` and `/statusline colour <mode>` also set the colour mode.

## Editor keys

| Key | Behavior |
| --- | --- |
| Up, Down, `j`, `k` | Move. |
| Home, End, Page Up, Page Down | Move further. |
| Space | Show or hide a module, or change a setting. |
| Shift+Up, Shift+Down, Alt+Up, Alt+Down, `[`, `]` | Move the module earlier or later. |
| Left, Right | Put the module on the left or right. |
| `1` to `9` | Put the module on that row. |
| `+`, `-` | Move the module to the next or previous row. |
| `s` | Add a `·` separator. |
| Delete, Backspace | Remove the selected separator. |
| `c` | Change the colour mode. |
| `t`, `T` | Change the colour of another plugin's module. |
| `p` | Switch between live and sample preview. |
| `r` | Restore defaults. |
| Enter, Ctrl+S | Save and close. |
| Escape | Close. Press it again to discard changes. |
| Ctrl+C | Discard changes and close. |

## Modules

| Module | Shows |
| --- | --- |
| Ready / working | Whether Pi is idle or running. |
| Model | The current model. |
| Thinking level | The reasoning level, for models that have one. |
| Working directory | The session folder. |
| Git branch | The current branch. |
| Session name | The thread name. |
| Context remaining | Context left. Warns above 70% and 90% used. |
| Token usage | Session input and output tokens. |
| Cache reads/writes | Session cache tokens. |
| Cost | Session cost. Shows `(sub)` when Pi reports an OAuth login. |

By default, row 1 has ready, model, thinking, directory, branch, and session name. Row 2 has context, tokens, cache, cost, and other plugins. Long rows wrap.

## Other plugins

Plugins that call `ctx.ui.setStatus(key, text)` show up as modules named `extension:<key>`. New ones appear by default. You can hide, move, and colour each one. Each key is one module.

Pi has one footer slot. If another plugin replaces the footer, run `/statusline on` to take it back.

If your layout only shows up after you run `/statusline`, another plugin replaced the footer at startup. For `pi-subagents`, set `"indicatorPosition": "status"` in `~/.pi/agent/subagents/settings.json` and run `/reload`.

## Settings file

Settings live in `~/.pi/agent/pi-qol/status-line.json`.

The fields are `version` (always `1`), `enabled`, `colorMode`, `showNewExtensionStatuses`, and `items`. Each item has:

- `id`: `state`, `model`, `thinking`, `cwd`, `git`, `session`, `context`, `tokens`, `cache`, `cost`, `extension:<key>`, or `separator:<n>`.
- `enabled`: `true` or `false`.
- `row`: a positive integer.
- `side`: `left` or `right`. Default `left`.
- `color`: for `extension:` items only. One of `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white`, or `gray`. Leave it out to keep the plugin's own colours.

Items show in list order within each row and side. An invalid file shows a warning and pi-qol uses defaults. Saving first copies the invalid file to `status-line.json.invalid-<timestamp>`.
