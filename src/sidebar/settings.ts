import { readFileSync } from 'node:fs';
import { writeJsonAtomic } from '../shared.ts';

/** Saved between sessions: the sidebar's share of the screen width, and whether Markdown opens rendered. */
export interface SidebarSettings { width: number; rendered: boolean }

export const DEFAULT_SETTINGS: SidebarSettings = { width: 0.45, rendered: false };
export const WIDTH_STEP = 0.05;

export const clampWidth = (width: number) => Math.round(Math.max(0.2, Math.min(0.8, width)) * 100) / 100;

export function loadSettings(path: string): SidebarSettings {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<SidebarSettings>;
    return {
      width: typeof value.width === 'number' && Number.isFinite(value.width) ? clampWidth(value.width) : DEFAULT_SETTINGS.width,
      rendered: typeof value.rendered === 'boolean' ? value.rendered : DEFAULT_SETTINGS.rendered,
    };
  } catch { return { ...DEFAULT_SETTINGS }; }
}

export function saveSettings(path: string, settings: SidebarSettings): void {
  void writeJsonAtomic(path, settings).catch(() => {});
}
