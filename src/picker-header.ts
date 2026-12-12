import type { Theme } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';

type HeaderTheme = Pick<Theme, 'fg'>;

/** State segments are in priority order. When the header wraps, trailing segments that do not fit are dropped. */
export function pickerHeader(title: string, state: string[], width: number): string[] {
  if (width < 1) return [];
  const segments = state.filter(Boolean);
  const join = (parts: string[]) => parts.join('  ');
  const right = join(segments);
  if (!right) return [truncateToWidth(title, width, '…')];
  const gap = width - visibleWidth(title) - visibleWidth(right);
  if (gap >= 2) return [title + ' '.repeat(gap) + right];
  let count = segments.length;
  while (count > 1 && visibleWidth(join(segments.slice(0, count))) > width) count--;
  const fitted = truncateToWidth(join(segments.slice(0, count)), width, '…');
  return [truncateToWidth(title, width, '…'), ' '.repeat(Math.max(0, width - visibleWidth(fitted))) + fitted];
}

export function stateField(theme: HeaderTheme, label: string, value: string): string {
  return theme.fg('muted', `${label}: `) + theme.fg('accent', value);
}

export function scopeState(theme: HeaderTheme, options: string[], active: number): string {
  return options.map((option, index) => index === active ? theme.fg('accent', `◉ ${option}`) : theme.fg('muted', `○ ${option}`))
    .join(theme.fg('muted', ' | '));
}

export function keyHints(theme: HeaderTheme, hints: [key: string, description: string][], width: number): string {
  const text = hints.map(([key, description]) => theme.fg('dim', key) + theme.fg('muted', ` ${description}`))
    .join(theme.fg('muted', ' · '));
  return truncateToWidth(text, width, '…');
}
