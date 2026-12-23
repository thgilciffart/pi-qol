export const DOMAINS = [
  { id: 'threads', label: 'Threads' },
  { id: 'agent', label: 'Agent' },
  { id: 'display', label: 'Display' },
  { id: 'tools', label: 'Tools' },
] as const;

export type DomainId = typeof DOMAINS[number]['id'];

export interface QolFeature {
  readonly id: string;
  readonly domain: DomainId;
  readonly label: string;
  readonly provides: string;
  /** Command that opens the feature's own settings when run with no arguments. */
  readonly settingsCommand?: string;
}

export const FEATURES = [
  { id: 'threads', domain: 'threads', label: 'Thread pickers', provides: '/open, /delete, /delete-threads' },
  { id: 'auto-name', domain: 'threads', label: 'Auto-name', provides: 'Names new threads', settingsCommand: 'auto-name' },
  { id: 'navigator', domain: 'threads', label: 'Search', provides: 'Ctrl+F, /find' },
  { id: 'trim', domain: 'threads', label: 'Trim', provides: 'Alt+T in /tree' },
  { id: 'ephemeral', domain: 'threads', label: 'Ephemeral chats', provides: '/ephemeral, Alt+P, /save' },
  { id: 'goal', domain: 'agent', label: 'Goals', provides: '/goal and goal tools' },
  { id: 'tasks', domain: 'agent', label: 'Tasks', provides: '/tasks, Alt+T, task tools' },
  { id: 'continue', domain: 'agent', label: 'Continue', provides: '/continue, Ctrl+Alt+C' },
  { id: 'thinking', domain: 'agent', label: 'Thinking keys', provides: 'Alt+, and Alt+.' },
  { id: 'ask-questions', domain: 'agent', label: 'Ask questions', provides: 'ask_user tool' },
  { id: 'autocomplete', domain: 'agent', label: 'Autocomplete', provides: 'AI prompt suggestions · Tab to accept · uses tokens', settingsCommand: 'autocomplete' },
  { id: 'preview', domain: 'display', label: 'Sidebar', provides: 'Files, side chats, Ctrl+Alt+B' },
  { id: 'status-line', domain: 'display', label: 'Status line', provides: '/statusline', settingsCommand: 'statusline' },
  { id: 'code-blocks', domain: 'display', label: 'Code blocks', provides: 'Framed code with line numbers' },
  { id: 'metrics', domain: 'display', label: 'Response metrics', provides: '/metrics', settingsCommand: 'metrics' },
  { id: 'working-timer', domain: 'display', label: 'Working timer', provides: 'Elapsed time and interrupt key in the editor border' },
  { id: 'latex', domain: 'display', label: 'LaTeX', provides: 'Unicode equations with optional image typesetting', settingsCommand: 'latex' },
  { id: 'markdown', domain: 'display', label: 'Rich Markdown', provides: 'Rendered files, image links, inline formatting and compact tables' },
  { id: 'export', domain: 'tools', label: 'HTML export', provides: '/better-export' },
  { id: 'plugins', domain: 'tools', label: 'Plugin manager', provides: '/plugins', settingsCommand: 'plugins' },
  { id: 'modern-tools', domain: 'tools', label: 'Prefer modern tools', provides: 'Search tools, jq and ast-grep · rewrites simple grep commands' },
] as const satisfies readonly QolFeature[];

export type FeatureId = typeof FEATURES[number]['id'];

export type QolFeatureEntry = QolFeature & { readonly id: FeatureId };

export function isFeatureId(value: string): value is FeatureId {
  return FEATURES.some(feature => feature.id === value);
}

function isDomainId(value: string): value is DomainId {
  return DOMAINS.some(domain => domain.id === value);
}

export function featuresForDomain(id: DomainId): QolFeatureEntry[] {
  return FEATURES.filter(feature => feature.domain === id);
}

export type QolTarget =
  | { kind: 'feature'; id: FeatureId }
  | { kind: 'domain'; id: DomainId };

/** Feature ids win over domain ids: `threads` is the feature, `domain:threads` the tab. */
export function resolveTarget(word: string): QolTarget | undefined {
  const text = word.trim().toLowerCase();
  const prefixed = /^domain:(\S+)$/.exec(text);
  if (prefixed) {
    const id = prefixed[1]!;
    return isDomainId(id) ? { kind: 'domain', id } : undefined;
  }
  if (isFeatureId(text)) return { kind: 'feature', id: text };
  if (isDomainId(text)) return { kind: 'domain', id: text };
  return undefined;
}

export function targetLabel(target: QolTarget): string {
  return target.kind === 'feature'
    ? FEATURES.find(feature => feature.id === target.id)!.label
    : `${DOMAINS.find(domain => domain.id === target.id)!.label} domain`;
}

export function targetChoices(): string[] {
  return [
    ...FEATURES.map(feature => feature.id),
    ...DOMAINS.map(domain => `domain:${domain.id}`),
  ];
}
