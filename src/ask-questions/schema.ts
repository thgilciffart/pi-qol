// Most fields are optional. normalizeQuestions in questions.ts applies the defaults.
import { Type, type Static } from "typebox";

export const QuestionOptionSchema = Type.Object({
	value: Type.Optional(
		Type.String({
			description: "Value returned when this option is chosen. Defaults to the label.",
		}),
	),
	label: Type.String({
		description: "Short label for the option.",
	}),
	description: Type.Optional(
		Type.String({
			description: "Explanation shown under the label.",
		}),
	),
	selected: Type.Optional(
		Type.Boolean({
			description: "Preselect this option (default: false).",
		}),
	),
});

export const QuestionSchema = Type.Object({
	id: Type.Optional(
		Type.String({
			description: 'Id used in the result, such as "scope". Defaults to q1, q2, and so on.',
		}),
	),
	label: Type.Optional(
		Type.String({
			description: 'Short tab label, such as "Scope". Defaults to Q1, Q2, and so on.',
		}),
	),
	question: Type.String({
		description: "The question text shown to the user.",
	}),
	header: Type.Optional(
		Type.String({
			description: "Context shown under the question.",
		}),
	),
	options: Type.Optional(
		Type.Array(QuestionOptionSchema, {
			description:
				"Choices to offer. Omit for a free-text question.",
		}),
	),
	multiple: Type.Optional(
		Type.Boolean({
			description: "Allow more than one option (default: false).",
		}),
	),
	allowOther: Type.Optional(
		Type.Boolean({
			description:
				'Offer a "Type something…" entry for one typed answer next to the options (default: true).',
		}),
	),
	required: Type.Optional(
		Type.Boolean({
			description:
				"Require an answer before submit (default: true).",
		}),
	),
	min: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "Minimum selections for a multi-select question.",
		}),
	),
	max: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "Maximum selections for a multi-select question.",
		}),
	),
	placeholder: Type.Optional(
		Type.String({
			description: "Placeholder for the empty text editor.",
		}),
	),
	otherLabel: Type.Optional(
		Type.String({
			description: 'Label for the typed-answer entry (default: "Type something…").',
		}),
	),
});

export const AskUserParamsSchema = Type.Object({
	title: Type.Optional(
		Type.String({
			description: "Title shown above the questionnaire.",
		}),
	),
	submitLabel: Type.Optional(
		Type.String({
			description: 'Label of the submit entry (default: "Submit").',
		}),
	),
	questions: Type.Array(QuestionSchema, {
		minItems: 1,
		maxItems: 12,
		description:
			"Questions to ask, in order. Each one gets its own tab.",
	}),
	mode: Type.Optional(
		Type.Union([Type.Literal("urgent"), Type.Literal("background")], {
			description:
				'"urgent" waits until the user answers or cancels. "background" (default) returns at once, and the answers arrive as steering at the next model or tool boundary. Background works only in the terminal UI. Other modes wait. Overrides noWait. Only one background questionnaire can be open at a time.',
		}),
	),
	noWait: Type.Optional(
		Type.Boolean({
			description:
				"Old alias. true means background, false means urgent. Prefer mode, which wins.",
		}),
	),
});

export const AskUserOutputSchema = Type.Object({
	cancelled: Type.Boolean({
		description: "True when the user cancelled the questionnaire before submitting.",
	}),
	pending: Type.Optional(
		Type.Boolean({
			description:
				"True while a background questionnaire is open. Answers arrive as a steering message.",
		}),
	),
	answers: Type.Array(
		Type.Object({
			id: Type.String({ description: "Question id from the request." }),
			question: Type.String({ description: "The question text." }),
			skipped: Type.Boolean({
				description: "True when an optional question was left unanswered.",
			}),
			answers: Type.Array(
				Type.Object({
					value: Type.String({ description: "Machine-readable answer value." }),
					label: Type.String({ description: "Human-readable answer label." }),
					custom: Type.Boolean({
						description: "True when the user typed this answer instead of choosing an option.",
					}),
				}),
			),
		}),
		{ description: "Answers in the same order as the requested questions." },
	),
});

export type AskUserParams = Static<typeof AskUserParamsSchema>;
export type AskUserOutput = Static<typeof AskUserOutputSchema>;
export type RawQuestion = Static<typeof QuestionSchema>;
export type RawQuestionOption = Static<typeof QuestionOptionSchema>;
