# Background threads

pi-qol does not run threads in the background. This page explains why, as of Pi 1.3.0.

## Why an extension cannot do it

The `pi` process owns the running agent. When you switch sessions, Pi aborts the run and disposes the session. The `session_before_switch` hook can cancel a switch, but it cannot hand a running request to another process. When Pi exits, extension code stops too.

A second Pi process on the same session file does not help. Each `SessionManager` keeps its own copy in memory and appends to the file with no lock, so two writers can corrupt the branches.

## What would work

A separate host process would own each session. The terminal would connect to it as a client. Closing the terminal would only disconnect, and the run would keep going.

The host would need to:

- Be the only writer of each session file.
- Send a reconnecting client the transcript, running tools, queued input, and open questions.
- Give each request an ID so a retry does not send it twice.
- Keep background questions open until a client answers.
- Keep each thread's folder, model, thinking level, tools, and extensions.
- Use the same Pi install as the terminal.

Pi 1.3.0 has no remote-session client for its terminal UI. This needs Pi support or a separate launcher, and pi-qol keeps the standard `pi` command.

## Pi Durable

[Pi Durable](https://earendil.com/posts/pi-durable/) has persistent conversations and reconnecting clients. It uses its own storage and extension registry, so Pi extensions and session files would need adapters. Its [API is experimental](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md).

## Stop and resume

An extension could stop the run and let another process continue from the saved history. That interrupts the running request or tool. The model may repeat a step that already had effects. This would be "resume after interruption", not a background run.
