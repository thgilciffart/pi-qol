import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import { errorMessage } from "./shared.ts";

const STATUS_KEY = "ephemeral";
const RETURN_ENTRY = "pi-qol-ephemeral-return";

/** Private fields that separate a file-backed `SessionManager` from `SessionManager.inMemory()`. */
interface SessionManagerInternals {
	persist?: boolean;
	sessionFile?: string;
	sessionDir?: string;
	flushed?: boolean;
}

/** Where each converted chat would have been stored, so /save writes back there. */
const ephemeralSessionDirs = new WeakMap<object, string>();

// `ctx.newSession()` inherits the old session's persistence and has no in-memory option.
export function makeSessionInMemory(sessionManager: SessionManager): boolean {
	try {
		const internals = sessionManager as unknown as SessionManagerInternals;
		if (typeof internals.persist !== "boolean") {
			return false;
		}
		// Pi's in-memory sessions have no session dir. Remember the dir this chat was
		// started with (a custom --session-dir or sessionDir setting, or the cwd's
		// default) so /save does not always fall back to the default directory.
		const sessionDir = sessionManager.getSessionDir();
		if (typeof sessionDir === "string" && sessionDir) {
			ephemeralSessionDirs.set(sessionManager, sessionDir);
		}
		internals.persist = false;
		internals.sessionFile = undefined;
		internals.sessionDir = "";
	} catch {
		return false;
	}
	return sessionManager.isPersisted() === false && sessionManager.getSessionFile() === undefined;
}

export async function saveSessionToDisk(sessionManager: SessionManager): Promise<string> {
	const header = sessionManager.getHeader();
	if (!header) {
		throw new Error("The session has no header to save.");
	}
	const dir = sessionManager.getSessionDir()
		|| ephemeralSessionDirs.get(sessionManager)
		|| SessionManager.create(sessionManager.getCwd()).getSessionDir();
	const fileTimestamp = new Date().toISOString().replace(/[:.]/g, "-");
	const path = join(dir, `${fileTimestamp}_${sessionManager.getSessionId()}.jsonl`);
	const lines = [header, ...sessionManager.getEntries()].map(entry => `${JSON.stringify(entry)}\n`).join("");
	const internals = sessionManager as unknown as SessionManagerInternals;
	if (typeof internals.persist !== "boolean") {
		throw new Error("This Pi version cannot save ephemeral chats.");
	}
	try {
		// Pi creates a cwd's default session directory lazily, on the first persisted
		// write. A chat started in a directory that has never saved a session has no
		// directory yet, so create it before writing.
		await mkdir(dir, { recursive: true });
		// "wx" fails instead of overwriting an existing file.
		await writeFile(path, lines, { flag: "wx" });
	} catch (error) {
		throw new Error(`Could not create ${path}: ${errorMessage(error)}`);
	}
	const previous = {
		persist: internals.persist,
		sessionFile: internals.sessionFile,
		sessionDir: internals.sessionDir,
		flushed: internals.flushed,
	};
	try {
		internals.persist = true;
		internals.sessionFile = path;
		internals.sessionDir = dir;
		internals.flushed = true;
		if (sessionManager.isPersisted() !== true || sessionManager.getSessionFile() !== path) {
			throw new Error("Pi did not accept the session file.");
		}
	} catch (error) {
		internals.persist = previous.persist;
		internals.sessionFile = previous.sessionFile;
		internals.sessionDir = previous.sessionDir;
		internals.flushed = previous.flushed;
		await unlink(path).catch(() => {});
		throw error;
	}
	ephemeralSessionDirs.delete(sessionManager);
	return path;
}

// `ReadonlySessionManager` hides `isPersisted()`, but the runtime object has it.
function isPersisted(ctx: ExtensionContext): boolean {
	return (ctx.sessionManager as SessionManager).isPersisted();
}

function refreshStatus(ctx: ExtensionContext): void {
	if (!ctx.hasUI) {
		return;
	}
	if (isPersisted(ctx)) {
		ctx.ui.setStatus(STATUS_KEY, undefined);
		return;
	}
	ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("warning", "◌ ephemeral"));
}

export default function ephemeralPlugin(pi: ExtensionAPI): void {
	let switching = false;
	pi.registerShortcut(Key.alt("p"), {
		description: "Start or leave an ephemeral chat",
		handler: () => {
			// Shortcut contexts lack newSession(), so run the command.
			pi.sendUserMessage("/ephemeral", { expandPromptTemplates: true });
		},
	});

	pi.registerCommand("ephemeral", {
		description: "Start or leave an ephemeral chat",
		handler: async (args, ctx) => {
			if (switching) return;
			const initialPrompt = args.trim();
			if (!isPersisted(ctx)) {
				const entries = ctx.sessionManager.getEntries();
				if (initialPrompt || entries.some(entry => entry.type === "message") || !ctx.isIdle() || ctx.hasPendingMessages()) {
					ctx.ui.notify("This chat is already ephemeral. You can leave it only while it is empty and idle.", "info");
					refreshStatus(ctx);
					return;
				}
				const previous = entries.findLast(entry => entry.type === "custom" && entry.customType === RETURN_ENTRY);
				const data = previous?.type === "custom" ? previous.data as { sessionFile?: unknown } | null : null;
				const target = typeof data?.sessionFile === "string" && data.sessionFile
					? data.sessionFile : SessionManager.create(ctx.cwd).getSessionFile()!;
				switching = true;
				try {
					const result = await ctx.switchSession(target, {
						withSession: async newCtx => {
							refreshStatus(newCtx);
							newCtx.ui.notify("Left the ephemeral chat.", "info");
						},
					});
					if (result.cancelled) ctx.ui.notify("Still in the ephemeral chat.", "info");
				} finally {
					switching = false;
				}
				return;
			}

			if (!ctx.hasUI) {
				ctx.ui.notify("Ephemeral chats need the interactive UI.", "error");
				return;
			}

			const previousSessionFile = ctx.sessionManager.getSessionFile();
			let inMemory = false;

			// After a successful switch, ctx is stale. Work on the new session runs in withSession().
			switching = true;
			try {
				const result = await ctx.newSession({
					setup: async (sessionManager) => {
						inMemory = makeSessionInMemory(sessionManager);
						if (inMemory && previousSessionFile) {
							sessionManager.appendCustomEntry(RETURN_ENTRY, { sessionFile: previousSessionFile });
						}
					},
					withSession: async (newCtx) => {
						refreshStatus(newCtx);
						if (inMemory) {
							newCtx.ui.notify("Ephemeral chat started. Nothing is saved unless you run /save.", "info");
						} else {
							newCtx.ui.notify(`Could not make this chat ephemeral. It will be saved.${initialPrompt ? " Your prompt was not sent." : ""}`, "error");
							return;
						}
						if (initialPrompt) {
							await newCtx.sendUserMessage(initialPrompt, { expandPromptTemplates: true });
						}
					},
				});

				if (result.cancelled) {
					ctx.ui.notify("No new chat was created.", "info");
				}
			} finally {
				switching = false;
			}
		},
	});

	// Extensions reload per session, so a saved session never sees /save.
	let saveShown = false;
	const maybeShowSave = (ctx: ExtensionContext): void => {
		if (saveShown || isPersisted(ctx)) return;
		if (!ctx.sessionManager.getEntries().some(entry => entry.type === "message")) return;
		saveShown = true;
		pi.registerCommand("save", {
			description: "Save this ephemeral chat",
			handler: async (_args, commandCtx) => {
				if (isPersisted(commandCtx)) {
					commandCtx.ui.notify("This chat is already saved.", "info");
					return;
				}
				if (!commandCtx.sessionManager.getEntries().some(entry => entry.type === "message")) {
					commandCtx.ui.notify("Nothing to save yet. Send a message first.", "info");
					return;
				}
				await commandCtx.waitForIdle();
				try {
					const path = await saveSessionToDisk(commandCtx.sessionManager as SessionManager);
					refreshStatus(commandCtx);
					commandCtx.ui.notify(`Saved to ${path}`, "info");
				} catch (error) {
					commandCtx.ui.notify(`Could not save: ${errorMessage(error)}`, "error");
				}
			},
		});
		// Rebuild the command picker so /save appears without a reload.
		if (ctx.hasUI) ctx.ui.addAutocompleteProvider(provider => provider);
	};

	pi.on("session_start", async (_event, ctx) => {
		refreshStatus(ctx);
		maybeShowSave(ctx);
	});

	// message_end fires before the entry is stored. agent_end and turn_end fire after.
	pi.on("agent_end", async (_event, ctx) => {
		maybeShowSave(ctx);
	});

	pi.on("turn_end", async (_event, ctx) => {
		maybeShowSave(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (ctx.hasUI) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
		}
	});
}
