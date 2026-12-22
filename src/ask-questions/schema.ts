import { Type, type Static } from "typebox";

export const QuestionOptionSchema = Type.Object({
	value: Type.Optional(
		Type.String({
			description: "Returned value; defaults to label.",
		}),
	),
	label: Type.String({
		description: "Option label.",
	}),
	description: Type.Optional(
		Type.String({
			description: "Text under the label.",
		}),
	),
	selected: Type.Optional(
		Type.Boolean({
			description: "Preselect (default false).",
		}),
	),
});

export const QuestionSchema = Type.Object({
	id: Type.Optional(
		Type.String({
			description: 'Result id, such as "scope" (default q1, q2, …).',
		}),
	),
	label: Type.Optional(
		Type.String({
			description: 'Tab label, such as "Scope" (default Q1, Q2, …).',
		}),
	),
	question: Type.String({
		description: "Question text.",
	}),
	header: Type.Optional(
		Type.String({
			description: "Context under the question.",
		}),
	),
	options: Type.Optional(
		Type.Array(QuestionOptionSchema, {
			description: "Choices; omit for free text.",
		}),
	),
	multiple: Type.Optional(
		Type.Boolean({
			description: "Allow multiple choices (default false).",
		}),
	),
	allowOther: Type.Optional(
		Type.Boolean({
			description: "Offer one typed answer next to options (default true).",
		}),
	),
	required: Type.Optional(
		Type.Boolean({
			description: "Require an answer (default true).",
		}),
	),
	min: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "Min selections for multiple; typed answer counts as one.",
		}),
	),
	max: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "Max selections for multiple; typed answer counts as one.",
		}),
	),
	placeholder: Type.Optional(
		Type.String({
			description: "Text editor placeholder.",
		}),
	),
	otherLabel: Type.Optional(
		Type.String({
			description: 'Typed-answer label (default "Type something…").',
		}),
	),
});

export const AskUserParamsSchema = Type.Object({
	title: Type.Optional(
		Type.String({
			description: "Questionnaire title.",
		}),
	),
	submitLabel: Type.Optional(
		Type.String({
			description: 'Submit label (default "Submit").',
		}),
	),
	questions: Type.Array(QuestionSchema, {
		minItems: 1,
		maxItems: 12,
		description: "Questions in order; one tab each (1-12).",
	}),
	mode: Type.Optional(
		Type.Union([Type.Literal("urgent"), Type.Literal("background")], {
			description:
				'"urgent" waits for answers. "background" (default) returns at once and steers answers at the next model or tool boundary. Background requires the terminal UI, else waits; one at a time. Overrides noWait.',
		}),
	),
	noWait: Type.Optional(
		Type.Boolean({
			description: "Legacy alias: true=background, false=urgent. mode wins.",
		}),
	),
});

export const AskUserOutputSchema = Type.Object({
	cancelled: Type.Boolean({
		description: "True if the user cancelled.",
	}),
	pending: Type.Optional(
		Type.Boolean({
			description: "True while background is open; answers arrive by steering.",
		}),
	),
	answers: Type.Array(
		Type.Object({
			id: Type.String({ description: "Question id." }),
			question: Type.String({ description: "Question text." }),
			skipped: Type.Boolean({
				description: "True if an optional question was left unanswered.",
			}),
			answers: Type.Array(
				Type.Object({
					value: Type.String({ description: "Machine-readable value." }),
					label: Type.String({ description: "Display label." }),
					custom: Type.Boolean({
						description: "True if the user typed the answer.",
					}),
				}),
			),
		}),
		{ description: "Answers in question order." },
	),
});

export type AskUserParams = Static<typeof AskUserParamsSchema>;
export type AskUserOutput = Static<typeof AskUserOutputSchema>;
export type RawQuestion = Static<typeof QuestionSchema>;
export type RawQuestionOption = Static<typeof QuestionOptionSchema>;
