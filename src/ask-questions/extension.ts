import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { runFallbackSurvey } from "./fallback.ts";
import {
	type AskResult,
	type NormalizedQuestion,
	type QuestionAnswer,
	DEFAULT_SUBMIT_LABEL,
	buildResult,
	formatAnswersText,
	normalizeQuestions,
	toStructuredOutput,
} from "./questions.ts";
import {
	defaultAskQuestionsConfigPath,
	loadAskQuestionsConfigSync,
} from "./config.ts";
import {
	AskUserOutputSchema,
	AskUserParamsSchema,
} from "./schema.ts";
import { runQuestionnaire, type QuestionnaireContext, type RunQuestionnaireOptions } from "./ui/ask-questionnaire.ts";

export interface AskQuestionsOptions {
	configPath?: string;
}

export interface AskToolDetails {
	cancelled: boolean;
	pending?: boolean;
	answers: QuestionAnswer[];
	questions: NormalizedQuestion[];
}

const TOOL_DESCRIPTION = `Ask the user one or more questions. Use it when you need a decision, preference, or fact that only the user can give.

Question types:
- Questions are single choice by default. Set multiple: true for multi-select.
- A question with no options is free text.
- Option questions also accept one typed answer, unless allowOther is false.
- Set required: false to make a question skippable, selected: true to preselect an option, and min or max to limit selections.

Modes:
- mode: "urgent" waits for the answers before any further work.
- mode: "background" (default) returns at once so you can keep working. The answers arrive as a steering message at the next model or tool boundary, before further work. It does not abort a running response or tool. Outside the terminal UI, background waits like urgent.
- noWait is an old alias: true means background, false means urgent. An explicit mode wins.

Guidelines:
- Use this tool instead of asking in prose when you need the answer to proceed.
- Group related questions into one call (2 to 6 questions).
- Give concrete, labeled options when you can. Use free text only when the answer is open.
- Put recommended options first.
- Use urgent when you need the answer before any further work. Use background only when you have independent work to do.`;

const NO_UI_TEXT = "Interactive UI is not available in this mode. Ask the user these questions in your reply instead:";

function questionsAsText(questions: NormalizedQuestion[]): string {
	return questions
		.map((question, index) => {
			const options =
				question.options.length > 0
					? `\n   Options: ${question.options.map((option) => option.label).join(", ")}`
					: "";
			const optional = question.required ? "" : " (optional)";
			return `${index + 1}. ${question.question}${optional}${options}`;
		})
		.join("\n");
}

function resultContent(result: AskResult): string {
	const text = formatAnswersText(result);
	return result.cancelled ? text : `User answered:\n${text}`;
}

function resultDetails(result: AskResult, questions: NormalizedQuestion[]): AskToolDetails {
	return { cancelled: result.cancelled, answers: result.answers, questions };
}

/** Undefined once the context is stale. */
function sessionOrigin(ctx: Pick<ExtensionContext, "sessionManager">): string | undefined {
	try {
		const manager = ctx.sessionManager;
		return JSON.stringify([manager?.getSessionId?.() || null, manager?.getSessionFile?.() || null]);
	} catch {
		return undefined;
	}
}

interface BackgroundSurvey {
	controller: AbortController;
	epoch: number;
	origin: string | undefined;
	/** What closed the survey before the user answered. */
	closedBy?: string;
}

export default function askQuestionsExtension(pi: ExtensionAPI, options: AskQuestionsOptions = {}): void {
	const loaded = loadAskQuestionsConfigSync(options.configPath ?? defaultAskQuestionsConfigPath());
	const tuiOnly = loaded.config.expose === "tui";
	// Background answers go only to the session that asked. The origin check catches a switch that fired no event.
	let backgroundSurvey: BackgroundSurvey | undefined;
	let shuttingDown = false;
	let sessionEpoch = 0;

	function closeBackground(closedBy?: string): void {
		const survey = backgroundSurvey;
		if (!survey) {
			return;
		}
		backgroundSurvey = undefined;
		survey.closedBy = closedBy;
		survey.controller.abort();
	}

	function isCurrent(survey: BackgroundSurvey, ctx: ExtensionContext): boolean {
		return !shuttingDown
			&& survey.epoch === sessionEpoch
			&& survey.origin !== undefined
			&& sessionOrigin(ctx) === survey.origin;
	}

	function askQuestions(
		ctx: QuestionnaireContext,
		questions: NormalizedQuestion[],
		options: RunQuestionnaireOptions,
	): Promise<AskResult> {
		if (ctx.mode !== "tui") {
			return runFallbackSurvey(ctx.ui, questions, options.signal);
		}
		// Both would share the editor slot, and the newer one would hide the background one for good.
		closeBackground("an urgent questionnaire");
		return runQuestionnaire(ctx, questions, options);
	}

	function startBackground(
		ctx: ExtensionContext,
		questions: NormalizedQuestion[],
		options: { title?: string; submitLabel: string },
	): void {
		const survey: BackgroundSurvey = {
			controller: new AbortController(),
			epoch: sessionEpoch,
			origin: sessionOrigin(ctx),
		};
		backgroundSurvey = survey;
		runQuestionnaire(ctx, questions, {
			...options,
			signal: survey.controller.signal,
			onDisplaced: () => {
				if (backgroundSurvey === survey) {
					closeBackground("another dialog");
				}
			},
		})
			.then(
				(result) => {
					if (!isCurrent(survey, ctx)) {
						return;
					}
					const content = result.cancelled && survey.closedBy
						? `The background questionnaire closed before the user answered because ${survey.closedBy} replaced it. Ask again if you still need these answers.`
						: resultContent(result);
					try {
						pi.sendMessage(
							{ customType: "ask_user:answers", content, display: true, details: resultDetails(result, questions) },
							{ triggerTurn: true, deliverAs: "steer" },
						);
					} catch {
						// The session runtime may have been replaced.
					}
				},
				(error: unknown) => {
					if (!isCurrent(survey, ctx)) {
						return;
					}
					// The tool result already said "pending", so tell the user instead of waiting forever.
					const reason = error instanceof Error ? error.message : String(error);
					try {
						ctx.ui.notify(`ask_user could not show the background questionnaire: ${reason}`, "error");
					} catch {
						// Best effort.
					}
				},
			)
			.finally(() => {
				if (backgroundSurvey === survey) {
					backgroundSurvey = undefined;
				}
			});
	}

	pi.on("session_start", (_event, ctx) => {
		sessionEpoch += 1;
		shuttingDown = false;
		closeBackground();
		if (tuiOnly && ctx.mode !== "tui") {
			pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "ask_user"));
		}
	});
	pi.on("session_shutdown", () => {
		sessionEpoch += 1;
		shuttingDown = true;
		closeBackground();
	});

	pi.registerTool<typeof AskUserParamsSchema, AskToolDetails>({
		name: "ask_user",
		label: "Ask User",
		description: TOOL_DESCRIPTION,
		promptSnippet:
			"ask_user: ask the user structured questions in an interactive questionnaire (tabs, multi-select, free-form).",
		promptGuidelines: [
			"Use ask_user when you need a decision or missing detail from the user. Put related questions in one call.",
			"Give ask_user questions labeled options where possible. Keep each question self-contained. Put recommended options first.",
			'Use mode: "urgent" when you need the answer before any further work. Use mode: "background" (default) when you have independent work. Background answers arrive at the next model or tool boundary.',
		],
		parameters: AskUserParamsSchema,
		outputSchema: AskUserOutputSchema,
		executionMode: "sequential",
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},

		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const questions = normalizeQuestions(params);
			if (questions.length === 0) {
				return {
					content: [{ type: "text", text: "No questions were provided." }],
					details: { cancelled: true, answers: [], questions },
					isError: true,
				};
			}
			if (!ctx.hasUI) {
				return {
					content: [{ type: "text", text: `${NO_UI_TEXT}\n${questionsAsText(questions)}` }],
					details: { cancelled: true, answers: [], questions },
					isError: true,
				};
			}

			const options = { title: params.title?.trim() || undefined, submitLabel: params.submitLabel?.trim() || DEFAULT_SUBMIT_LABEL };
			const mode = params.mode ?? (params.noWait === false ? "urgent" : "background");
			if (mode === "background" && ctx.mode === "tui") {
				if (backgroundSurvey && !isCurrent(backgroundSurvey, ctx)) {
					closeBackground();
				}
				if (backgroundSurvey) {
					return {
						content: [
							{
								type: "text",
								text: "Another background questionnaire is already open. Wait for its answers before asking again.",
							},
						],
						details: { cancelled: true, pending: true, answers: [], questions },
						isError: true,
					};
				}
				startBackground(ctx, questions, options);
				return {
					content: [
						{
							type: "text",
							text: "The user sees the questionnaire in the background. Continue with other work. The answers arrive as a steering message at the next model or tool boundary. Use them before further work.",
						},
					],
					details: { cancelled: false, pending: true, answers: [], questions },
					structuredContent: toStructuredOutput(buildResult(questions, new Map(), false, true)),
				};
			}

			const result = await askQuestions(ctx, questions, { ...options, signal });
			return {
				content: [{ type: "text", text: resultContent(result) }],
				details: resultDetails(result, questions),
				structuredContent: toStructuredOutput(result),
			};
		},

		renderCall(args, theme, _context) {
			const questions = Array.isArray(args.questions) ? args.questions : [];
			const count = questions.length;
			let text =
				theme.fg("toolTitle", theme.bold("ask_user ")) +
				theme.fg("muted", `${count} question${count === 1 ? "" : "s"}`);
			const labels = questions
				.map((question, index) => question.label?.trim() || question.id?.trim() || `Q${index + 1}`)
				.join(", ");
			if (labels.length > 0) {
				text += theme.fg("dim", ` (${labels})`);
			}
			const first = questions[0]?.question;
			if (typeof first === "string" && first.length > 0) {
				text += `\n${theme.fg("dim", `  ${first}`)}`;
			}
			return new Text(text, 0, 0);
		},

		renderResult(result, _options, theme, _context) {
			const details = result.details;
			const content = result.content[0];
			const contentText = content?.type === "text" ? content.text : undefined;
			if (!details) {
				return new Text(contentText ?? "", 0, 0);
			}
			if (details.pending) {
				return result.isError
					? new Text(contentText ?? "Background questionnaire busy", 0, 0)
					: new Text(theme.fg("muted", "Waiting for the user in the background"), 0, 0);
			}
			if (details.cancelled) {
				return new Text(theme.fg("warning", "Cancelled"), 0, 0);
			}
			const lines = details.answers.map((answer) => {
				const label = theme.fg("accent", answer.label);
				if (answer.skipped) {
					return `${label}${theme.fg("dim", ": skipped")}`;
				}
				if (answer.entries.length === 0) {
					return `${label}${theme.fg("dim", ": no answer")}`;
				}
				const values = answer.entries
					.map((entry) =>
						entry.custom
							? `${theme.fg("muted", "(typed) ")}${theme.fg("text", entry.value)}`
							: theme.fg("text", entry.label),
					)
					.join(theme.fg("dim", ", "));
				return `${label}${theme.fg("muted", ": ")}${values}`;
			});
			return new Text(lines.join("\n"), 0, 0);
		},
	});
}
