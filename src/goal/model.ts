import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';

export const MIN_BLOCKED_TURNS = 3;
const objectiveLimit = 4000;
const counter = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const goalSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  objective: Type.String({ pattern: '\\S', maxLength: objectiveLimit }),
  status: Type.Enum(['active', 'paused', 'blocked', 'budget_limited', 'complete']),
  tokenBudget: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  tokensUsed: counter,
  timeUsedMs: Type.Number({ minimum: 0 }),
  turns: counter,
});

export type Goal = Static<typeof goalSchema>;
export type GoalStatus = Goal['status'];

export function readGoal(data: unknown): Goal | undefined {
  return Value.Check(goalSchema, data) ? { ...data } : undefined;
}

export function validateObjective(objective: string): string {
  const value = objective.trim();
  if (!value || [...value].length > objectiveLimit) throw new Error(`Goal objective must contain 1 to ${objectiveLimit} characters.`);
  return value;
}

export function validateBudget(budget: number): number {
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error('Token budget must be a positive safe integer.');
  return budget;
}
