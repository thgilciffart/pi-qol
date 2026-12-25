# Goal reference

A goal is an objective for the current session. The agent keeps taking turns until it verifies the goal is done, you pause it, the token budget runs out, or it gets stuck.

## Commands

| Command | Behavior |
| --- | --- |
| `/goal` | Shows the goal, status, tokens, budget, and time. |
| `/goal <objective>` | Sets a new goal and starts work. |
| `/goal --tokens N <objective>` | Sets a new goal with a token budget. |
| `/goal pause` | Pauses the goal and stops the running turn. |
| `/goal resume` | Resumes a paused or blocked goal. |
| `/goal clear` | Removes the goal. The running turn finishes. |
| `/goal edit` | Opens an editor for the objective. |
| `/goal edit <objective>` | Changes the objective and keeps usage and budget. |
| `/goal budget N` | Sets the token budget. Does not resume the goal. |

An objective is 1 to 4,000 characters. To continue after the budget runs out, raise it and resume:

```text
/goal budget 100000
/goal resume
```

## Editor indicator

The editor border shows the goal state, for example:

- `Pursuing goal (2m, 12.5K tokens)`
- `Pursuing goal (12.5K / 50K tokens)` with a budget
- `Goal paused (12.5K tokens, /goal resume)`
- `Goal stalled (12.5K tokens, /goal resume)`
- `Goal unmet (63.9K / 50K tokens)`
- `Goal achieved (2m, 12.5K tokens)`

## Pausing and steering

- Escape pauses the goal.
- A normal message steers the goal without pausing it.
- The agent pauses only when you clearly ask it to stop.
- After a pause, a message that tells the agent to keep going lets it resume.
- After three turns in a row with no tool calls, the goal stops as stalled.
- A provider error blocks the goal.
- Reopening the session, moving in the tree, or reloading restores the goal as paused.

Pausing or clearing does not undo what tools already did.

Pi appends hidden goal instructions when the objective, status or budget changes. Usage counters stay out of those instructions to preserve prompt caching. Automatic compaction restores the current instructions and keeps the goal running. A cancelled compaction pauses it, and a failed one blocks it.

## Model tools

- `get_goal` returns the goal and remaining tokens.
- `create_goal` takes `objective` and optional `token_budget`. The agent uses it only when you ask for a goal.
- `update_goal` sets `active`, `complete`, `blocked`, or `paused`. The agent must show evidence before `complete`. The tool rejects `blocked` before three goal turns. The agent judges whether the same blocker persisted for all three.

## Token usage

Usage is input plus cache-write plus output tokens. Cache reads do not count. The budget is checked after each reply, so a reply can go over it. When the budget runs out, the agent writes one summary and stops.

Time counts only while the goal runs in this Pi process.

Goals are saved in the session. Ephemeral chats keep them in memory.

## Source

This is a TypeScript port of Codex goals. It is based on [OpenAI's goal guide](https://developers.openai.com/cookbook/examples/codex/using_goals_in_codex) and [`openai/codex` at `67f0994`](https://github.com/openai/codex/tree/67f0994b532b8740f14b5b738af7b7b2a915b1d6/codex-rs/ext/goal).

Differences from Codex:

- Goals live in session entries, not a thread database.
- It adds `--tokens` and `/goal budget`.
- Goals restore as paused.
- Errors use `blocked`.
- It has no plan mode rules, account limit checks, subagent accounting, or attachments.
