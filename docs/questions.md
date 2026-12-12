# Questionnaire reference

pi-qol includes the `ask_user` tool from [pi-ask-questions](https://github.com/thgilciffart/pi-ask-questions) (MIT license). The agent uses it to ask single-choice, multiple-choice, and typed questions. Each question gets a tab, plus a review tab when there are several.

## Modes

- `mode: "background"` is the default. The agent keeps working while you answer. Your answers reach it at the next step.
- `mode: "urgent"` makes the agent wait for your answers.

Only one background questionnaire can be open. Switching or closing the session cancels it.

Outside the terminal UI, the tool behaves differently:

- In RPC mode, such as T3 Code, each question is a dialog and the agent waits.
- In print and JSON modes, the tool returns the questions as text.

The older `noWait` field still works. `true` means background and `false` means urgent. `mode` wins if both are set.

## Keys

| Key | Action |
| --- | --- |
| Tab, Shift+Tab | Switch questions. |
| Up, Down, Home, End | Move. |
| Page Up, Page Down | Move eight options. |
| Space, 1 to 9 | Select or clear an option. |
| A, C | Select all or clear all, for multiple choice. |
| Enter | Confirm, or submit from the review tab. |
| `\` then Enter | New line in a typed answer. |
| Escape twice, Ctrl+C | Cancel. |

## Parameters

```json
{
	"mode": "background",
	"questions": [
		{
			"id": "scope",
			"question": "Which packages should change?",
			"multiple": true,
			"min": 1,
			"options": [
				{ "label": "Core", "value": "core" },
				{ "label": "CLI", "value": "cli" }
			]
		}
	]
}
```

`questions` takes 1 to 12 entries. Each needs `question`.

| Field | Meaning |
| --- | --- |
| `id`, `label` | Result ID and tab label. Default `q1` and `Q1`, then `q2` and `Q2`, and so on. |
| `header` | Text below the question. |
| `options` | Choices with `label` and optional `value`, `description`, and `selected`. Leave it out for a typed question. |
| `multiple` | Allow several choices. Default `false`. |
| `allowOther` | Allow one typed answer next to the choices. Default `true`. |
| `required` | Require an answer. Default `true`. |
| `min`, `max` | Selection limits for multiple choice. |
| `placeholder`, `otherLabel` | Editor placeholder and typed-answer label. |

Top-level `title` and `submitLabel` set the title and submit button text.

## Results

The result has a text summary and `structuredContent` with `cancelled`, optional `pending`, and `answers`. Each answer has `id`, `question`, `skipped`, and a list of `{ value, label, custom }` selections. While `pending` is true, the answer lists are empty.

## Configuration

Settings live in `~/.pi/agent/pi-qol/ask-questions.json`:

```json
{ "version": 1, "expose": "tui" }
```

- `"expose": "all"` is the default. The model sees the tool in every mode.
- `"expose": "tui"` shows the tool to the model only in the terminal UI. In other modes, the model asks in plain text.

To turn the tool off, run `/qol off ask-questions`.

Remove the standalone pi-ask-questions package before you use this one. Loading both causes an `ask_user` conflict.
