// RPC hosts show each dialog as a fresh single-choice prompt, so multi-select keeps
// its state in [x] markers and a Done entry.
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import {
	type AnswerEntry,
	type AskResult,
	type NormalizedQuestion,
	type QuestionAnswer,
	answerError,
	buildResult,
	makeAnswer,
} from "./questions.ts";

type FallbackUI = Pick<ExtensionUIContext, "select" | "input" | "notify">;

export async function runFallbackSurvey(
	ui: FallbackUI,
	questions: NormalizedQuestion[],
	signal?: AbortSignal,
): Promise<AskResult> {
	const answers = new Map<string, QuestionAnswer>();
	const dialogOptions = signal ? { signal } : undefined;
	const done = (cancelled: boolean): AskResult => buildResult(questions, answers, cancelled);

	for (const question of questions) {
		if (signal?.aborted) {
			return done(true);
		}
		let answered: boolean;
		if (question.options.length === 0) {
			answered = await askFreeForm(ui, question, answers, dialogOptions);
		} else {
			answered = await askOptions(ui, question, answers, dialogOptions);
		}
		if (!answered) {
			return done(true);
		}
	}
	return done(false);
}

type DialogOptions = { signal: AbortSignal } | undefined;

function titleFor(question: NormalizedQuestion): string {
	return question.header ? `${question.question}\n${question.header}` : question.question;
}

async function askFreeForm(
	ui: FallbackUI,
	question: NormalizedQuestion,
	answers: Map<string, QuestionAnswer>,
	options: DialogOptions,
): Promise<boolean> {
	while (true) {
		const typed = await ui.input(titleFor(question), question.placeholder ?? "", options);
		if (typed === undefined) {
			return false;
		}
		const value = typed.trim();
		if (value.length === 0) {
			if (!question.required) {
				answers.set(question.id, makeAnswer(question, [], true));
				return true;
			}
			ui.notify("An answer is required.", "warning");
			continue;
		}
		answers.set(question.id, makeAnswer(question, [{ value, label: value, custom: true }]));
		return true;
	}
}

async function askOptions(
	ui: FallbackUI,
	question: NormalizedQuestion,
	answers: Map<string, QuestionAnswer>,
	options: DialogOptions,
): Promise<boolean> {
	const selected = new Set<number>();
	question.options.forEach((option, index) => {
		if (option.selected && (question.multiple || selected.size === 0)) {
			selected.add(index);
		}
	});
	let custom: AnswerEntry | undefined;
	const doneLabel = "Done";
	const customLabel = `${question.otherLabel} (type an answer)`;
	const skipLabel = "Skip this question";

	const choices = (): string[] => {
		const optionLabels = question.options.map((option, index) =>
			question.multiple
				? `${selected.has(index) ? "[x]" : "[ ]"} ${index + 1}. ${option.label}`
				: option.label,
		);
		return [
			...optionLabels,
			doneLabel,
			...(question.allowOther ? [customLabel] : []),
			...(!question.required ? [skipLabel] : []),
		];
	};

	/** Returns false to ask again. */
	const submit = (entries: AnswerEntry[], skipped: boolean): boolean => {
		const error = answerError(question, makeAnswer(question, entries, skipped));
		if (error) {
			ui.notify(error, "warning");
			return false;
		}
		answers.set(question.id, makeAnswer(question, entries, skipped));
		return true;
	};

	while (true) {
		const currentChoices = choices();
		const choice = await ui.select(titleFor(question), currentChoices, options);
		if (choice === undefined) {
			return false;
		}
		if (choice === skipLabel) {
			answers.set(question.id, makeAnswer(question, [], true));
			return true;
		}
		if (choice === customLabel) {
			const typed = await ui.input(titleFor(question), question.placeholder ?? "", options);
			if (typed === undefined) {
				return false;
			}
			const value = typed.trim();
			custom = value ? { value, label: value, custom: true } : undefined;
			continue;
		}
		const index = currentChoices.indexOf(choice);
		if (index >= 0 && index < question.options.length) {
			if (!question.multiple) {
				const option = question.options[index];
				return submit([
					{ value: option.value, label: option.label, custom: false },
					...(custom ? [custom] : []),
				], false);
			}
			if (selected.has(index)) {
				selected.delete(index);
			} else {
				selected.add(index);
			}
			continue;
		}
		if (choice === doneLabel) {
			const entries: AnswerEntry[] = [
				...question.options
					.filter((_, optionIndex) => selected.has(optionIndex))
					.map((option) => ({ value: option.value, label: option.label, custom: false })),
				...(custom ? [custom] : []),
			];
			if (submit(entries, !question.required && entries.length === 0)) {
				return true;
			}
			continue;
		}
	}
}
