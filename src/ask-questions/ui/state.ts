import {
	type AnswerEntry,
	type NormalizedOption,
	type NormalizedQuestion,
	type QuestionAnswer,
	makeAnswer,
} from "../questions.ts";

export type QuestionRow =
	| { kind: "option"; option: NormalizedOption; index: number }
	| { kind: "custom" }
	| { kind: "skip" };

export function optionEntry(option: NormalizedOption): AnswerEntry {
	return { value: option.value, label: option.label, custom: false };
}

function typedEntry(value: string): AnswerEntry {
	return { value, label: value, custom: true };
}

/** Single-select keeps only the first preselected option. */
export function initialAnswers(questions: NormalizedQuestion[]): Map<string, QuestionAnswer> {
	const answers = new Map<string, QuestionAnswer>();
	for (const question of questions) {
		const preselected = question.options.filter((option) => option.selected).map(optionEntry);
		const entries = question.multiple ? preselected : preselected.slice(0, 1);
		if (entries.length > 0) {
			answers.set(question.id, makeAnswer(question, entries));
		}
	}
	return answers;
}

/** An empty optional answer counts as skipped. */
export function withEntries(question: NormalizedQuestion, entries: AnswerEntry[]): QuestionAnswer {
	return makeAnswer(question, entries, entries.length === 0 && !question.required);
}

export function listedEntries(answer: QuestionAnswer): AnswerEntry[] {
	return answer.entries.filter((entry) => !entry.custom);
}

export function typedValue(answer: QuestionAnswer): string | undefined {
	return answer.entries.find((entry) => entry.custom)?.value;
}

export function isOptionSelected(answer: QuestionAnswer, option: NormalizedOption): boolean {
	return answer.entries.some((entry) => !entry.custom && entry.value === option.value);
}

export function withTypedText(
	question: NormalizedQuestion,
	answer: QuestionAnswer,
	text: string,
): QuestionAnswer {
	const value = text.trim();
	const listed = listedEntries(answer);
	return withEntries(question, value ? [...listed, typedEntry(value)] : listed);
}

/** `full` is true when `max` blocked the selection. */
export function toggleMultiple(
	question: NormalizedQuestion,
	answer: QuestionAnswer,
	option: NormalizedOption,
): { answer: QuestionAnswer; full: boolean } {
	const index = answer.entries.findIndex((entry) => !entry.custom && entry.value === option.value);
	if (index >= 0) {
		return { answer: withEntries(question, answer.entries.toSpliced(index, 1)), full: false };
	}
	if (question.max !== undefined && answer.entries.length >= question.max) {
		return { answer: withEntries(question, answer.entries), full: true };
	}
	return { answer: withEntries(question, [...answer.entries, optionEntry(option)]), full: false };
}

export function toggleSingle(
	question: NormalizedQuestion,
	answer: QuestionAnswer,
	option: NormalizedOption,
): QuestionAnswer {
	const typed = answer.entries.filter((entry) => entry.custom);
	const entries = isOptionSelected(answer, option) ? typed : [optionEntry(option), ...typed];
	return withEntries(question, entries);
}

/** Selects as many options as `max` allows next to the typed answer. */
export function selectAll(question: NormalizedQuestion, answer: QuestionAnswer): QuestionAnswer {
	const typed = answer.entries.filter((entry) => entry.custom);
	const capacity = question.max === undefined
		? question.options.length
		: Math.max(0, question.max - typed.length);
	return withEntries(question, [...question.options.slice(0, capacity).map(optionEntry), ...typed]);
}

export function rowsFor(question: NormalizedQuestion): QuestionRow[] {
	const rows: QuestionRow[] = question.options.map((option, index) => ({ kind: "option", option, index }));
	if (question.allowOther) {
		rows.push({ kind: "custom" });
	}
	if (!question.required) {
		rows.push({ kind: "skip" });
	}
	return rows;
}

export function initialCursor(question: NormalizedQuestion | undefined): number {
	return Math.max(0, question?.options.findIndex((option) => option.selected) ?? 0);
}
