# Codebase map

`index.ts` reads the bundle settings and registers each enabled feature. Each feature module exports a function that takes Pi's `ExtensionAPI`. `/qol` always registers.

## Feature modules

| Feature | Entry point | Other files | Commands and tools |
| --- | --- | --- | --- |
| Bundle settings | [`src/qol/index.ts`](../src/qol/index.ts) | `features.ts` lists features and tabs. `config.ts` stores switches. `editor.ts` draws the editor. `registry.ts` lets Ctrl+E reuse feature commands. | `/qol` |
| Goals | [`src/goal/index.ts`](../src/goal/index.ts) | `model.ts` saved data, `state.ts` run state, `commands.ts` parsing, `prompts.ts` agent text, `format.ts` formatting, `ui.ts` editor indicator. | `/goal`, `create_goal`, `get_goal`, `update_goal` |
| Tasks | [`src/tasks/index.ts`](../src/tasks/index.ts) | `schema.ts` TypeBox schemas, `model.ts` task state and transitions, `activity.ts` zero-cost live summaries and token formatting, `commands.ts` parsing and formatting, `prompts.ts` agent text and context reminder, `ui.ts` live header, grouped/flat widget, and tool renderers. | `/tasks`, Alt+T, `task_create`, `task_update`, `task_get`, `task_list` |
| Automatic names | [`src/auto-name.ts`](../src/auto-name.ts) | [`model-picker.ts`](../src/model-picker.ts) wraps Pi's model picker. | `/auto-name` |
| Autocomplete | [`src/autocomplete.ts`](../src/autocomplete.ts) | Shares the editor with goals and the model picker with automatic naming. | `/autocomplete` |
| Prefer modern tools | [`src/modern-tools.ts`](../src/modern-tools.ts) | [`shell-grep.ts`](../src/shell-grep.ts) checks Bash commands with `@aliou/sh`. | None |
| Plugins | [`src/plugins/index.ts`](../src/plugins/index.ts) | `draft.ts` holds unsaved edits. `native-picker.ts` wraps Pi's resource picker. `compact-list.ts` draws the list. | `/plugins` |
| Thread picker | [`src/threads.ts`](../src/threads.ts) | [`thread-picker.ts`](../src/thread-picker.ts) is the list. [`thread-transcript.ts`](../src/thread-transcript.ts) is the read-only viewer with search. [`threads/search.ts`](../src/threads/search.ts) picks searchable fields. | `/open`, `/delete`, `/delete-threads` |
| Search | [`src/navigator.ts`](../src/navigator.ts) | Shows the current branch in the viewer from `thread-transcript.ts`. | `/find`, Ctrl+F |
| Sidebar | [`src/sidebar/index.ts`](../src/sidebar/index.ts) | `sidebar.ts` draws the tab bar and collapse chevron. `file-tab.ts`, `chat-tab.ts`, and `launcher-tab.ts` implement tabs. `chat-commands.ts` handles side-chat slash commands (`/send`, `/model`, `/thinking`, etc.) and `!bash`. `bridge.ts` provides `read_side_chat` and `@side:` mentions. `scroll-body.ts` handles scrolling, selection, and OSC-8 links. `side-chat.ts` forks/archives sessions and exposes `read_main_thread` & `send_to_main_thread`. | `/preview`, `/side`, `read_side_chat`, Ctrl+Alt+B, Ctrl+`/`, link clicks |
| Trim | [`src/trim.ts`](../src/trim.ts) | `planTrim` and `applyTrim` work out what to cut. `trimSession` backs up and rewrites the session through Pi's private `SessionManager` fields. `setTreeKeyHook` wraps Pi's tree picker so Alt+T runs `/trim <id>`. | Alt+T in `/tree` |
| Ephemeral chats | [`src/ephemeral.ts`](../src/ephemeral.ts) | Sets Pi's private session fields so history stays in memory. `saveSessionToDisk` writes it to a file for `/save`. | `/ephemeral`, `/save`, Alt+P |
| Rich Markdown | [`src/rich-markdown.ts`](../src/rich-markdown.ts) | [`heading-size.ts`](../src/heading-size.ts) scales paired heading rows at terminal write time on Kitty 0.40+. | `/qol on markdown` |
| LaTeX | [`src/latex.ts`](../src/latex.ts) | `markdown.ts` shares the block and inline renderers with code cards. Unicode is the default. In image mode, `latex-worker.mjs` typesets display and inline equations off the UI thread. | `/latex` |
| Working timer | [`src/working-timer.ts`](../src/working-timer.ts) | Updates Pi’s working message once per second. | None |
| Response statistics | [`src/metrics.ts`](../src/metrics.ts) | `metrics/config.ts` and `metrics/editor.ts` hold the layout settings. | `/metrics` |
| Code blocks | [`src/code-blocks.ts`](../src/code-blocks.ts) | [`typst-highlight.ts`](../src/typst-highlight.ts) highlights Typst. | None |
| Interrupted turns | [`src/continue.ts`](../src/continue.ts) | None. | `/continue`, Ctrl+Alt+C |
| Thinking level | [`src/thinking.ts`](../src/thinking.ts) | None. | Alt+, and Alt+. |
| Status line | [`src/status-line/index.ts`](../src/status-line/index.ts) | Settings, commands, footer, data, drawing, text cleanup, and the editor are separate files. | `/statusline` |
| HTML export | [`src/export/index.ts`](../src/export/index.ts) | `target.ts` picks the path. `native-export.ts` wraps Pi's exporter. Other files handle theme, redaction, math, and printing. | `/better-export` |
| Questionnaires | [`src/ask-questions/index.ts`](../src/ask-questions/index.ts) | `extension.ts` registers the tool. `questions.ts` and `schema.ts` define answers. `fallback.ts` uses dialogs outside the terminal UI. `ui/` draws the questionnaire. | `ask_user` |

[`src/shared.ts`](../src/shared.ts) has small helpers that several features use.

`src/goal.ts` and `src/goal-ui.ts` keep old import paths. The code lives in `src/goal/`.

## Persistence

| Feature | Data | Storage |
| --- | --- | --- |
| Bundle settings | Feature switches | `<agent directory>/pi-qol/qol.json` |
| LaTeX | Rendering mode, display size and background, inline mode and height | `<agent directory>/pi-qol/latex.json` |
| Autocomplete | Prediction model, effort and prompt | `<agent directory>/pi-qol/autocomplete.json` |
| Goals | Objective, status, budget, tokens, time, and turns | `pi-qol-goal` session entries |
| Goal continuation | Hidden requests to keep working | `pi-qol-goal-continuation` messages |
| Tasks | Task list state | `pi-qol-tasks` session entries |
| Tasks | Hidden context reminder | `pi-qol-tasks` messages |
| Response statistics | Per-reply statistics | `pi-qol-metrics` session entries |
| Response statistics | Layout | `<agent directory>/pi-qol/metrics.json` |
| Ephemeral chats | The saved chat to return to | `pi-qol-ephemeral-return` entries, in memory |
| Interrupted turns | Hidden request to continue | `pi-qol-continue` messages |
| Automatic names | Model, effort, and prompt | `<agent directory>/pi-qol/auto-name.json` |
| Status line | Modules and colours | `<agent directory>/pi-qol/status-line.json` |
| Questionnaires | Settings | `<agent directory>/pi-qol/ask-questions.json` |
| Questionnaires | Background answers | `ask_user:answers` messages |
| Plugins | Extension filters | Pi's global and project `settings.json` |
| Sidebar | Width and Markdown view | `<agent directory>/pi-qol/sidebar.json` |
| Side chats | Forked side-chat sessions | `<session directory>/sidechats/<session>/` |
| Trim | Rewrites the session file. Keeps a copy first. | `<system temp>/pi-qol-trim/` |

Search stores nothing. Exports write files but do not change the session.

## Tests

`bun run check` type-checks. `bun test` runs the Bun tests. [`test/index.test.ts`](../test/index.test.ts) loads the whole bundle and checks what it registers. Goal and continuation tests drive a real Pi session with local model fixtures. Export tests run the HTML viewer in JSDOM.

`bun pm pack --dry-run` lists the package files: `index.ts`, `src/`, `docs/`, the README, and the license.

After a Pi upgrade, run the full suite. Session storage, terminal rendering, and HTML export depend on Pi internals.

Re-wrapping the main chat renders every message in the session, so the sidebar never does it on every frame. Its split root returns its own pi-tui layout node: the chat keeps a fixed layout width, and a negative or positive stack gap places the sidebar edge over the chat or beside blank space. Slides and `+`/`-` move only the edge and re-wrap the chat once. Drags re-wrap live only while a re-wrap fits in a frame. Otherwise the chat re-wraps when the pointer rests or is released. Code blocks cache their highlighting per message, so a re-wrap only re-wraps.

Background threads are not implemented. See the [background thread assessment](background-threads.md).
