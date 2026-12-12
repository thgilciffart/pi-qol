# Plugin reference

`/plugins` turns installed Pi extensions on and off. A package with several extensions shows each file in a folder tree with its own checkbox.

## Commands

| Command | Behavior |
| --- | --- |
| `/plugins`, `/plugins global` | Opens global settings. |
| `/plugins project` | Opens project settings. The project must be trusted. |

The picker needs the terminal UI and does not open while Pi is busy.

## Keys

| Key | Behavior |
| --- | --- |
| Type | Search names, paths, and package sources. |
| Up, Down, Page Up, Page Down | Move. |
| Space or Enter | Toggle the extension and move to the next one. |
| Tab | Switch between global and project settings. |
| Ctrl+S | Save and reload Pi. |
| Escape or Ctrl+C | Close and discard changes. |

## Scopes

Global settings go to `~/.pi/agent/settings.json`. Project settings go to `<project>/.pi/settings.json`.

In project mode, each global extension cycles through three states:

- Inherit uses the global choice.
- Load turns it on for this project.
- Unload turns it off for this project.

## Saving

Ctrl+S saves both scopes and reloads Pi. If Pi is busy, it saves and asks you to run `/reload`. Other Pi windows pick up the change at their next reload.

## Limits

- The picker handles extensions only, not skills, prompts, or themes.
- It does not show Pi's built-in extensions or ones loaded with `-e`.
- It does not install or remove packages.
- `/qol` controls the [features inside pi-qol](qol.md).

If you disable pi-qol, `/plugins` goes away. Run `pi config` in a terminal to turn it back on, then restart Pi.
