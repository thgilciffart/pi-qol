# Statistics and command reference

## Response statistics

A row under each final reply shows input, output, rate, TTFT, and cost. After you change Pi's output padding, run `/reload` to realign old rows.

Run `/metrics` to choose the stats and their order.

- Space shows or hides the selected stat.
- Shift+Up, Shift+Down, `[`, and `]` reorder.
- `e` sets the separator text.
- Enter or Ctrl+S saves.

Settings live in `<agent directory>/pi-qol/metrics.json`.

| Value | Meaning |
| --- | --- |
| Input | `↑` is Pi's estimate of the tokens in your messages since the last reply. It leaves out system prompts, assistant messages, and tool results. |
| Output | Output tokens the provider reports, including reasoning if the provider counts it. |
| TTFT | Time from the request to the first text, thinking, or tool-call output. Includes network time. |
| Tokens per second | Output tokens divided by the seconds after the first output. |
| Cost | Pi's cost for the reply in USD, to four decimal places. |
| Model | The model ID. Hidden by default. |
| Working time | Time from the first model request to the end of the final reply, including tool calls. Hidden by default. |

TTFT and rate are estimates because one stream chunk can hold several tokens. A value that cannot be computed shows `n/a`. The rows are saved in the session but never sent to the model.

## Commands

| Command | Behavior |
| --- | --- |
| `/continue` | Resumes an interrupted reply. Same as Ctrl+Alt+C. |
| `/auto-name [option]` | Sets up automatic thread names. See the [automatic naming reference](auto-name.md). |
| `/statusline [option]` | Opens the status line editor. See the [status line reference](status-line.md). |
| `/latex` | Sets display size and background, inline math mode (Typeset, Compact, Unicode), and inline height. |
| `/metrics` | Chooses the response statistics. |
| `/goal [objective]` | Shows or sets the goal. See the [goal reference](goals.md). |
| `/tasks [show\|hide\|list\|clear]` | Shows, hides, lists, or clears the task list. Alt+T toggles the widget. See the [task reference](tasks.md). |
| `/find [text]` | Opens the [session viewer](#transcript-viewer) on the current branch. With text, starts the search. Ctrl+F does the same with no text. |
| `/preview [path]` | Shows a file in the [sidebar](../README.md#sidebar). With no path, opens the sidebar launcher. |
| `/side [prompt]` | Starts a side chat in the [sidebar](../README.md#sidebar) from the current conversation. |
| `/trim <id>` | Cuts at a tree entry. Alt+T in `/tree` runs it. See the [README](../README.md#trim-the-session). |
| `/open [search text]` | Opens the [thread picker](#thread-picker-keys) to switch threads. |
| `/delete` | Deletes the current thread after you confirm, then starts a new chat. |
| `/delete-threads [search text]` | Opens the thread picker to delete threads. |
| `/ephemeral [prompt]` | Starts a chat that is not saved, and sends the prompt if given. |
| `/save` | Saves an ephemeral chat as a normal session. Listed only when the ephemeral chat has messages. |
| `/better-export [flags] [file.html]` | Saves the session as HTML. |

`/continue` does not add a user message or clear the editor. It does nothing while Pi is busy or the chat is empty.

Deleting removes only the selected session files. A failed removal does not stop the others. pi-qol cannot tell if another Pi process has a thread open. The All projects tab covers Pi's default session folder and the current project's session folder.

`/open` and the delete commands wait for the agent to finish before they act. If the selected file is gone or the switch fails, you stay in the current thread.

## Thread picker keys

The picker lists saved threads, except the current one. The current project starts grouped by date. All projects starts grouped by project.

| Key | Behavior |
| --- | --- |
| Type | Search. |
| Tab | Switch between the current project and all projects. |
| Ctrl+G | Change grouping. |
| Shift+Up, Shift+Down | Sort ascending or descending. |
| Ctrl+T | Show the highlighted thread in the [transcript viewer](#transcript-viewer). |
| Up, Down, Page Up, Page Down, Home, End | Move. |
| Space or Enter | Select the thread and move down. |
| Ctrl+A | Select all matching threads. |
| Ctrl+D | Delete the selected threads, or the highlighted one. |
| Escape | Close without deleting. |

In the confirmation view, Enter deletes, N goes back, and Escape closes. The confirmation includes selected threads that the search hides.

In `/open`, rows have no checkboxes. Enter opens the thread, and Space, Ctrl+A, and Ctrl+D type into the search box.

### Transcript viewer

Ctrl+T in the thread picker, Ctrl+F, and `/find` open this read-only viewer. From the picker, it shows every message in the file, including other branches. From Ctrl+F and `/find`, it shows the current branch.

| Key | Behavior |
| --- | --- |
| Ctrl+F, `/` | Open the search box. |
| Type | Search. Lowercase text ignores case. Any capital letter makes it match case. |
| Up, Down, Ctrl+N, Ctrl+P | In the search box, go to the next or previous match. |
| Enter | Close the search box and keep the matches. |
| `n`, `N` | Next or previous match. |
| Tab, Shift+Tab, `]`, `[` | Next or previous user message. |
| Enter | In Ctrl+F and `/find` only: close and scroll the chat to this spot. Fullscreen mode only. |
| Up, Down | Scroll one row. |
| Page Up, Page Down, Space | Scroll one page. |
| Home, End | Go to the start or end. |
| Mouse wheel | Scroll in Pi fullscreen mode. |
| Ctrl+O | Expand or collapse tool output (collapsed by default). |
| `t`, Ctrl+T | Hide or show thinking blocks (`t` only in `/open`'s Ctrl+T viewer). |
| Escape | Clear the search. With no search, close. |
| Ctrl+T, Ctrl+C, `q` | Close. |

The viewer uses Pi's own message components. It removes terminal escape codes from saved text, drops image data, and skips lines that are not valid JSON.

## Export flags

| Flag | Behavior |
| --- | --- |
| `--conversation` | Keeps only user and assistant text and images on the current branch. |
| `--redact` | Hides credentials, private keys, bearer headers, email addresses, home paths, and the project path. Shows a preview first. |
| `--redact-text "literal"` | Also hides this exact text. You can repeat it. |
| `--share` | `--conversation` plus `--redact`. Nothing is uploaded. |
| `--` | Treats the next arguments as the filename. |

The default filename is `pi-session-<timestamp>.html`. Relative paths start at the chat's working directory. `~/` means your home folder. Missing folders are created.

Pi asks whether to save at your path or in a new folder under `/tmp`. On Windows, it uses the system temp folder.

You can export during a reply. The file holds what Pi had saved at that moment. Ephemeral chats cannot be exported.

Math uses `$...$`, `\(...\)`, `$$...$$`, and `\[...\]`. KaTeX, CSS, and fonts are embedded, so the file works offline.

## Compatibility

pi-qol targets Pi 1.3.x and is tested against 1.3.0.

Some features use private Pi fields because Pi has no public API for them: ephemeral chats, trim, the fullscreen viewer, and HTML export. If a field is missing, the feature reports an error or falls back.

pi-qol owns the `ask_user` tool and the `/ephemeral` and `/better-export` commands. Remove their standalone packages to avoid conflicts.
