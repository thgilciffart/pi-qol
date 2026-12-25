import type { Theme, ThemeBg } from '@earendil-works/pi-coding-agent';
import { colorToRgb, indexedColor, sliceByColumn, visibleWidth } from '@earendil-works/pi-tui';

const SGR = /\x1b\[([0-9;]*)m/g;

function dimSgr(_match: string, params: string): string {
  if (!params) return '\x1b[0;2m';
  const parts = params.split(';');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p === '38' || p === '48') {
      const mode = parts[i + 1];
      const count = mode === '5' ? 3 : mode === '2' ? 5 : 1;
      out.push(...parts.slice(i, i + count));
      i += count - 1;
    } else if (p === '' || p === '0') {
      out.push('0', '2');
    } else if (p === '1' || p === '22') {
      out.push('2');
    } else {
      out.push(p);
    }
  }
  return `\x1b[${out.join(';')}m`;
}

/** Dim an ANSI-styled line without breaking truecolor/256-color SGR codes. */
export function dimLine(line: string): string {
  if (!line || line.startsWith('\x1b_G') || line.startsWith('\x1b]1337;')) return line;
  return `\x1b[2m${line.replace(SGR, dimSgr)}\x1b[22m`;
}

/** Dim columns [0, splitX) of a composited screen row, leaving the sidebar bright. */
export function dimLeftPane(line: string, splitX: number, totalWidth: number): string {
  if (splitX <= 0 || !line || line.startsWith('\x1b_G') || line.startsWith('\x1b]1337;')) return line;
  const left = sliceByColumn(line, 0, splitX, true);
  const right = sliceByColumn(line, splitX, Math.max(0, totalWidth - splitX), true);
  const pad = ' '.repeat(Math.max(0, splitX - visibleWidth(left)));
  return `${dimLine(left)}${pad}\x1b[0m${right}`;
}

/** Dim columns [start, end) of a composited screen row, leaving [0, start) and [end, totalWidth) untouched. */
export function dimSpan(line: string, start: number, end: number, totalWidth: number): string {
  if (start <= 0) return dimLeftPane(line, end, totalWidth);
  if (end <= start || !line || line.startsWith('\x1b_G') || line.startsWith('\x1b]1337;')) return line;
  const clampedStart = Math.min(start, totalWidth);
  const clampedEnd = Math.min(end, totalWidth);
  if (clampedEnd <= clampedStart) return line;
  const before = sliceByColumn(line, 0, clampedStart, true);
  const middle = sliceByColumn(line, clampedStart, clampedEnd - clampedStart, true);
  const after = sliceByColumn(line, clampedEnd, Math.max(0, totalWidth - clampedEnd), true);
  const padBefore = ' '.repeat(Math.max(0, clampedStart - visibleWidth(before)));
  const padMiddle = ' '.repeat(Math.max(0, (clampedEnd - clampedStart) - visibleWidth(middle)));
  return `${before}${padBefore}\x1b[0m${dimLine(middle)}${padMiddle}\x1b[0m${after}`;
}

function paintBgAnsi(start: string, text: string): string {
  const patched = text.replace(SGR, (match, params: string) => {
    if (!params) return `${match}${start}`;
    const parts = params.split(';');
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (p === '38' || p === '48') { i += parts[i + 1] === '5' ? 2 : parts[i + 1] === '2' ? 4 : 0; continue; }
      if (p === '' || p === '0' || p === '49') return `${match}${start}`;
    }
    return match;
  });
  return `${start}${patched}\x1b[49m`;
}

/** Apply a theme background across `text`, reapplying it after any inner ANSI reset so pills never show gaps. */
export function paintBg(theme: Theme, bg: ThemeBg, text: string): string {
  const start = theme.getBgAnsi?.(bg);
  if (!start) return theme.bg(bg, text);
  return paintBgAnsi(start, text);
}

// #4 Pi Lavender (#af87d7) with crisp dark ink (#0f1420) and 85% brightness close-hover shade.
const LAVENDER_RGB: readonly [number, number, number] = [175, 135, 215];
const LAVENDER_BG = `\x1b[48;2;${LAVENDER_RGB.join(';')}m`;
const DARK_INK = '\x1b[38;2;15;20;32m';
const CLOSE_HOVER_BRIGHTNESS = 0.85;

function scaleBgAnsi(r: number, g: number, b: number, factor: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * factor)));
  return `\x1b[48;2;${clamp(r)};${clamp(g)};${clamp(b)}m`;
}

function bgRgb(theme: Theme, bg: ThemeBg): readonly [number, number, number] | undefined {
  const ansi = theme.getBgAnsi?.(bg);
  const tc = ansi?.match(/\x1b\[48;2;(\d+);(\d+);(\d+)m/);
  if (tc) return [Number(tc[1]), Number(tc[2]), Number(tc[3])];
  const color = theme.colors?.[bg];
  if (color) {
    const { r, g, b } = colorToRgb(color);
    return [r, g, b];
  }
  const idx = ansi?.match(/\x1b\[48;5;(\d+)m/);
  if (idx) {
    const { r, g, b } = colorToRgb(indexedColor(Number(idx[1])));
    return [r, g, b];
  }
  return undefined;
}

function paintWithStart(start: string, text: string, end: string): string {
  const patched = text.replace(SGR, (match, params: string) => {
    if (!params) return `${match}${start}`;
    const parts = params.split(';');
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      if (p === '38' || p === '48') { i += parts[i + 1] === '5' ? 2 : parts[i + 1] === '2' ? 4 : 0; continue; }
      if (p === '' || p === '0' || p === '39' || p === '49') return `${match}${start}`;
    }
    return match;
  });
  return `${start}${patched}${end}`;
}

/** High-contrast Pi Lavender (#af87d7) active pill with dark ink (#0f1420) across dark and light modes. */
export function paintActivePill(theme: Theme, text: string): string {
  if (typeof theme.getFgAnsi !== 'function') return paintBg(theme, 'selectedBg', theme.fg('text', text));
  return paintWithStart(LAVENDER_BG + DARK_INK, text, '\x1b[39;49m');
}

/** 85% brightness shade of the tab's own background for hovered close buttons. */
export function paintCloseHover(theme: Theme, text: string, active: boolean): string {
  if (active) {
    if (typeof theme.getFgAnsi !== 'function') return paintBg(theme, 'selectedBg', theme.bold(theme.fg('text', text)));
    return `${scaleBgAnsi(...LAVENDER_RGB, CLOSE_HOVER_BRIGHTNESS)}\x1b[1m${DARK_INK}${text}\x1b[22;39;49m`;
  }
  const fg = theme.bold(theme.fg('text', text));
  const rgb = bgRgb(theme, 'userMessageBg');
  if (!rgb) return paintBg(theme, 'userMessageBg', fg);
  return paintBgAnsi(scaleBgAnsi(...rgb, CLOSE_HOVER_BRIGHTNESS), fg);
}

/** Codex-style key hints: bold key + dim label, separated by middots. */
export function formatHints(theme: Theme, items: readonly ([string, string] | string)[]): string {
  const sep = theme.fg('dim', ' · ');
  return items.map(item => typeof item === 'string'
    ? item
    : item[1]
      ? `${theme.bold(theme.fg('text', item[0]))} ${theme.fg('dim', item[1])}`
      : theme.bold(theme.fg('text', item[0]))).join(sep);
}
