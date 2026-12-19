const MAX_LABEL_LENGTH = 60;

type WorkingLabelListener = (label: string | undefined) => void;

let current: string | undefined;
let timerActive = false;
const listeners = new Set<WorkingLabelListener>();

function normalizeLabel(label: string | undefined): string | undefined {
  if (label === undefined) return undefined;
  const singleLine = label
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!singleLine) return undefined;
  const chars = [...singleLine];
  if (chars.length <= MAX_LABEL_LENGTH) return singleLine;
  return `${chars.slice(0, MAX_LABEL_LENGTH - 1).join('').trimEnd()}…`;
}

export function getWorkingLabel(): string | undefined {
  return current;
}

export function setWorkingLabel(label?: string): void {
  const next = normalizeLabel(label);
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener(current);
}

export function subscribeWorkingLabel(listener: WorkingLabelListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the working timer currently owns the working message for this run. */
export function setWorkingTimerActive(active: boolean): void {
  timerActive = active;
}

export function isWorkingTimerActive(): boolean {
  return timerActive;
}
