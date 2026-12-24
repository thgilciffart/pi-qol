# pi-qol

Extra commands and shortcuts for [Pi](https://pi.dev).

## Features

- [`/qol`](#configure-pi-qol) turns features on and off.
- [`ask_user`](#answer-questions) lets the agent ask you questions.
- [Autocomplete](#autocomplete) suggests your next message after Pi replies.
- [Automatic thread names](#name-threads) for new chats.
- [`/goal`](#work-toward-a-goal) keeps the agent working toward an outcome.
- [`/tasks`](#track-tasks) shows a Claude Code–style task list above the editor.
- [Prefer modern tools](#prefer-modern-tools) guides search and converts simple `grep` commands to `rg`.
- [`/plugins`](#toggle-plugins) turns installed Pi extensions on and off.
- The editor shows `Working for 12s (esc to interrupt)` while Pi runs. Disable it with `/qol off working-timer`.
- [Response statistics](docs/reference.md#response-statistics) under each reply.
- [LaTeX](#latex) shows inline and display math as selectable Unicode text.
- [Code block cards](#code-blocks) with line numbers and a Copy button.
- [`/statusline`](#customise-the-status-line) sets the footer layout and colours.
- [`/continue`](#continue-interrupted-work) resumes an interrupted reply.
- [Alt+, and Alt+.](#change-the-thinking-level) change the thinking level.
- [`/ephemeral`](#start-an-ephemeral-chat) starts a chat that is not saved.
- [Ctrl+F and `/find`](#search-the-session) search the current session.
- [Alt+T in `/tree`](#trim-the-session) cuts part of the session tree.
- [Sidebar](#sidebar) opens files and side chats in tabs beside the chat.
- [`/open`](#open-a-thread) switches to a saved thread.
- [`/delete` and `/delete-threads`](#delete-threads) delete saved threads.
- [`/better-export`](#export-a-chat) saves the chat as HTML.

## Install

You need Node.js 22.19 or later and Pi 1.3.x.

First, remove any standalone package that pi-qol replaces:

```sh
pi remove git:github.com/thgilciffart/pi-ask-questions
pi remove npm:pi-ask-questions
pi remove npm:@thgilciffart/pi-ephemeral
pi remove npm:pi-better-export
```

Then install pi-qol and run `/reload` in Pi:

```sh
pi install npm:@thgilciffart/pi-qol
```

For the development version, use `pi install git:github.com/thgilciffart/pi-qol`.

## Configure pi-qol

Run `/qol`. Autocomplete and Rich Markdown start off. All other features start on.

- Tab and Shift+Tab switch tabs.
- Up and Down select a row.
- Space or Enter toggles a feature. Ctrl+E opens settings for features marked `^E`.
- `s` or Ctrl+S saves and reloads Pi.
- Escape cancels.

Commands:

```text
/qol status
/qol off auto-name
/qol on auto-name
/qol off domain:display
/qol reset
```

See the [settings reference](docs/qol.md) for feature IDs.

## Answer questions

The agent can call the `ask_user` tool to ask you single-choice, multiple-choice, or typed questions.

- Tab switches questions.
- Space or a number key selects an option.
- Enter confirms.
- Escape twice or Ctrl+C cancels.

See the [questionnaire reference](docs/questions.md).

## Autocomplete

Run `/qol on autocomplete` to enable it. After Pi finishes a reply, a suggested follow-up can appear in dim text in the empty main editor.

- Tab puts the suggestion in your draft. Review or edit it, then press Enter to send.
- Typing hides the suggestion. Clear your draft to bring it back without another model request. Escape dismisses a visible suggestion.

Run `/autocomplete` to choose the model, reasoning effort and prompt. You can also open Autocomplete settings from the Agent tab in `/qol`.

```text
/autocomplete status
/autocomplete model fireworks/auto
/autocomplete effort high
/autocomplete prompt
/autocomplete prompt default
/autocomplete reset
```

The model and effort follow the chat by default. Use `/autocomplete model current` or `/autocomplete effort current` to restore either one. Pi adjusts effort to a level the selected model supports. `/autocomplete status` shows the full prompt.

Each prediction costs an extra model request. With the same model, the plugin reuses Pi's prepared conversation, including system instructions and tool context, and the session ID to help the provider reuse cached input. Cache hits depend on the provider. The prediction cannot run tools or change the chat history.

If you select another model or Pi has no prepared context, the request includes only the prediction prompt and up to 2,000 characters from each of the last four user and assistant text messages. That model's provider receives this text. The plugin never sends unsent drafts.

Run `/qol off autocomplete` to disable it.

## Name threads

Pi names a new thread after your first message. Run `/auto-name` to set the model, effort, and prompt.

```text
/auto-name model provider/model-id
/auto-name effort low
/auto-name prompt
/auto-name off
/auto-name now
```

See the [automatic naming reference](docs/auto-name.md).

## Work toward a goal

```text
/goal Make the checkout tests pass without changing the public API
/goal --tokens 50000 Reduce benchmark latency below 120 ms
```

The agent keeps working until it verifies the goal is done. The editor border shows the goal's status, time, and tokens.

- `/goal pause`, `/goal resume`, and `/goal clear` control the goal.
- `/goal edit` changes the objective.
- Escape pauses the goal.
- A normal message steers the goal without pausing it.

A reopened session restores its goal as paused. See the [goal reference](docs/goals.md).

## Track tasks

For work with three or more steps or when you ask for a task list, Pi gets guidance even with a custom system prompt. The agent tracks work with `task_create`, `task_update`, `task_get`, and `task_list`. While Pi runs, a live spinner header with elapsed time and output tokens sits above the task tree:

```text
⠋ Choosing a date, time, and location… (10s · ↓ 1.0k tokens · Alt+T to hide)
└  ■ Choose a date, time, and location for the picnic
   □ Plan the food and drink list › blocked by #1
   ✔ Prepare gear and send invitations
```

- `■` is in progress, `□` is pending, and `✔` is completed. Optional `group` headers organize larger lists into sections with `(done/total)` counts.
- The top line updates live from active tool calls, streamed thinking headings, or the active task's `activeForm` with zero extra model requests.
- Alt+T or `/tasks` shows or hides the widget. `/tasks list` prints the list, and `/tasks clear` removes every task.
- Tasks with dependencies show `› blocked by #1`. The agent cannot block a task on itself or create a dependency cycle.
- When every task is completed, the list clears at the end of the turn. Otherwise it persists across turns and session reloads.

See the [task reference](docs/tasks.md).

## Prefer modern tools

Pi favours its active `grep`, `find` and `ls` tools. In Bash, the agent gets guidance to use `rg` for text, `fd` for filenames, `jq` for JSON and `ast-grep` for structural searches. To enable all three built-ins, set `"defaultTools": ["+grep", "+find", "+ls"]` in `~/.pi/agent/settings.json`. pi-qol leaves tool selection to Pi.

With `rg` on your PATH, simple Bash searches using `grep`, `egrep` or `fgrep` run through ripgrep automatically. For example, `grep -Ei 'error|warning'` in a pipeline becomes `rg --no-config -i 'error|warning' -`. Pi displays the original command. The rewrite supports simple patterns, explicit filenames and the flags `-E`, `-F`, `-i`, `-v` and `-n`.

If any detected local grep command needs unsupported options, recursive traversal, `zgrep` or a wrapper, pi-qol blocks the entire call and suggests alternatives. It leaves `git grep`, remote SSH commands and mentions of grep in data alone. Commands assembled at runtime can escape detection. Run `/qol off modern-tools` to disable the prompt and command handling.

## Toggle plugins

Run `/plugins`.

- Type to search.
- Space toggles the selected extension.
- Tab switches between global and project settings.
- Ctrl+S saves and reloads Pi.
- Escape discards changes.

See the [plugin reference](docs/plugins.md).

## LaTeX

Put display math on its own lines between `$$` and `$$` or `\[` and `\]`. For example,

```tex
$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$
```

Inline math such as `$x^2$` and `\(\alpha + \beta\)` appears as x² and α + β. Display equations also use selectable terminal text. Unsupported formulas keep their LaTeX source.

For typeset equations, enable images in Pi, open `/latex`, switch **Rendering** to **Images**, and save. MathJax and resvg render completed equations locally on compatible terminals. Inline images require Kitty graphics support. In image mode you can adjust display size and background, choose Typeset, Compact, or Unicode inline math, and set the inline height. Compact uses one row. Auto height gives fractions and limits extra room. In fullscreen image mode, **Copy** copies the display equation’s LaTeX source without delimiters.

## Code blocks

Code cards show a language icon, a normalized name such as Python or JavaScript, and line numbers. With Rich Markdown on Kitty 0.40+, coloured Nerd Font logos occupy two columns in a single-row header. Narrow cards and other terminals use compact icons, with text badges for JavaScript and TypeScript. Set `PI_QOL_CODE_ICONS=0` to hide badges and icons. Shell and Typst have dedicated highlighting. In Pi fullscreen mode, each card has a Copy button. Copied text leaves out line numbers.

## Customise the status line

Run `/statusline` to choose the footer modules, their row and side, and their colours. The editor also lists status text from other plugins.

- Left and Right pick a side.
- `1` to `9` pick a row.
- Shift+Up, Shift+Down, `[`, and `]` reorder.
- `s` adds a separator.
- `t` and `T` change the colour of another plugin's module.
- Enter or Ctrl+S saves.

`/statusline off` restores Pi's footer. See the [status line reference](docs/status-line.md).

## Continue interrupted work

After you press Escape, press Ctrl+Alt+C or run `/continue` to resume the reply. Your editor text stays. Use `/goal resume` for a paused goal.

## Change the thinking level

Alt+, and Alt+. step to the previous or next thinking level the model supports.

## Start an ephemeral chat

Press Alt+P or run `/ephemeral [prompt]` to start a chat that is not saved to disk. Files that tools or exports write still go to disk.

Before you send a message, Alt+P returns to the saved chat. Run `/save` to save the ephemeral chat as a normal session.

Pi uses Alt+P for the previous model. To free it, add this to `~/.pi/agent/keybindings.json` and run `/reload`:

```json
{
	"app.model.cycleBackward": "shift+ctrl+p"
}
```

## Search the session

Press Ctrl+F or run `/find [text]` to open the current branch in a full-screen, read-only view. With text, `/find` starts the search. The view does not change the session.

| Key | Action |
| --- | --- |
| Type | Search. Lowercase text ignores case. |
| Enter, while typing | Close the search box. |
| Up, Down, Ctrl+N, Ctrl+P | Go to the next or previous match while you type. |
| `n`, `N` | Go to the next or previous match. |
| Ctrl+F, `/` | Search again. |
| Tab, Shift+Tab, `]`, `[` | Go to your next or previous message. |
| Enter | Close and scroll the chat to this spot. Fullscreen mode only. |
| Up, Down, Page Up, Page Down, Home, End | Scroll. |
| Ctrl+O | Expand or collapse tool output (collapsed by default). |
| `t`, Ctrl+T | Hide or show thinking blocks (`t` in the `/open` viewer). |
| Escape | Clear the search, then close. |

The same keys, except Enter, work in the Ctrl+T viewer of `/open` and `/delete-threads`.

Pi warns at startup that Ctrl+F is also the editor's cursor-right key. To stop the warning, add this to `~/.pi/agent/keybindings.json` and run `/reload`:

```json
{
	"tui.editor.cursorRight": "right"
}
```

## Trim the session

1. Run `/tree` and select a point.
2. Press Alt+T.
3. Choose **Cut after this point** or **Cut this point and after**.

Ctrl+D resets the tree filter. Ctrl+O cycles filters.

If you cut a side branch, the tree has no branch there.

If the cut includes where you are now, Pi moves you to the kept point first. If that point is your message, its text goes back into the editor.

Before the cut, pi-qol copies the session file to a `pi-qol-trim` folder in the system temp folder and shows the path. Ephemeral chats have no file, so they get no copy.

## Sidebar

In fullscreen mode, a `‹` chevron sits in the top-right corner to expand or collapse a tabbed sidebar for files and side chats beside the chat. The inactive pane dims while the sidebar is open.

- Click `‹`, press **Ctrl+Alt+B** or **Ctrl+/**, or run `/preview` with no path to open the launcher (highlighted on `+`). It lists saved side chats, files mentioned in the chat, and searches git-tracked project files as you type.
- Click a file link in the chat, or run `/preview <path>` (add `:42` or `#L42` to open at line 42).
- Run `/side [prompt]` or pick **+ New side chat** in the launcher to start a side chat from your current point in the conversation.

| Key | Effect |
| --- | --- |
| Up, Down, Page Up, Page Down, Home, End, wheel | Scroll (`j`, `k`, and Space also scroll files). |
| `p`, Ctrl+P, `v`, Ctrl+Shift+V | Switch Markdown files between source and rendered preview. |
| Drag text | Select and copy without line numbers. Wrapped lines rejoin. |
| Ctrl+A | Copy the whole file or side chat. |
| `+`, `-`, or drag the left edge | Make the sidebar wider or narrower. |
| Ctrl+Page Up, Ctrl+Page Down, Alt+`[`, Alt+`]` | Switch tabs. |
| Ctrl+W, or click `×` | Close the tab. |
| Ctrl+T, or click `+` | Toggle **Open in sidebar** (launcher). |
| Ctrl+Alt+B, or click `›` / `‹` | Collapse or expand the sidebar. |
| Ctrl+`/`, Tab | Switch focus between the main chat and the sidebar. |
| Ctrl+C | In a side chat, archive it after confirming. |
| Escape | Close a file or launcher; in a side chat, stop streaming, jump to bottom, or return to the main chat. |

Side chats run a separate agent starting from a fork of your conversation at the current branch point, with a multiline Pi editor, `/` slash commands (`/send [queue|steer] [request]`, `/model`, `/thinking`, `/compact`, `/name`, `/copy`, `/steer`, `/archive`, `/help`, `/skill:*`, prompt templates), `@file` autocomplete, `!cmd` / `!!cmd` bash commands, `Shift+Tab` / `Alt+,` / `Alt+.` thinking switching, `Ctrl+P` model cycling, and a full status line. They have `read_main_thread` to check newer messages in the live parent thread and `send_to_main_thread` (only when you explicitly ask) to hand off back to main. In the main chat, type `@side:` to autocomplete and mention any open or saved side chat, and the main agent can inspect it via `read_side_chat`. Saved side chats live next to the parent session under `sidechats/<session>/` (archived ones move to `archived/`); empty ones are discarded on close.

Run `/qol on markdown` or enable **Rich Markdown** under **Display** to open Markdown files rendered by default. Press `p` to switch views. In chat and previews, all six heading levels use selectable text without leading hashes. On Kitty 0.40 or newer, short plain ASCII headings use native text sizing at 200%, 150%, and 125% for H1–H3. Formatted or wide headings, other terminals, and sessions inside tmux or screen use normal-sized text with theme colours, bold, underline, and italics. Set `PI_QOL_HEADING_SIZE=0` to disable scaling. Rich Markdown shows narrow tables as labeled rows, decodes HTML entities, and formats simple inline tags such as `<kbd>` and `<br>`. Images appear as labeled links, with the destination printed when hyperlinks are unavailable. Pi does not fetch the images.

pi-qol remembers the sidebar width and whether Markdown opens rendered, in `~/.pi/agent/pi-qol/sidebar.json`. A link to a line always opens the source.

kitty and some other terminals use Ctrl+Shift+V to paste, so Pi never sees it. Use `p`, Ctrl+P, or `v` there.

pi-qol asks the model to write file paths as links, such as `[README.md](README.md)`. Clicking links inside previewed Markdown or side chats works too. Web links still open in the browser. Links need a terminal that Pi detects as supporting them, such as kitty, Ghostty, WezTerm, or iTerm2.

## Open a thread

Run `/open [search text]` to pick a saved thread and switch to it. Enter opens it. Escape cancels. Ctrl+T shows the thread without opening it.

## Delete threads

Deleting removes the session file. You cannot undo it.

Run `/delete` to delete the current thread. To delete several:

1. Run `/delete-threads` and type to search.
2. Press Space or Enter to select threads.
3. Press Ctrl+D.
4. Press Enter to confirm.

Tab switches between this project and all projects. Ctrl+T shows the highlighted thread. See the [thread picker keys](docs/reference.md#thread-picker-keys).

## Export a chat

```text
/better-export
/better-export "exports/My session.html"
/better-export --share --redact-text "Acme Internal" sharing.html
```

The HTML file has the theme, offline LaTeX, search, and a Print / PDF button. `--share` keeps only the conversation and lets you review redactions. Redaction does not check images.

See the [export flags](docs/reference.md#export-flags).

## Develop

You need Bun and Pi.

```sh
bun install --frozen-lockfile
bun run check
bun test
```

Run `pi -e ./index.ts` to try the checkout, or `pi install .` to install it.

See the [codebase map](docs/architecture.md) and [publishing steps](docs/publishing.md).

[MIT license](LICENSE). Bundled KaTeX assets keep their own license notices.
