import { readFileSync } from 'node:fs';
import { writeJsonAtomic } from '../shared.ts';

export interface SidebarSettings { width: number; rendered: boolean; renderedChosen?: boolean }

export const DEFAULT_SETTINGS: SidebarSettings = { width: 0.3, rendered: false };
export const WIDTH_STEP = 0.05;

export const clampWidth = (width: number) => Math.round(Math.max(0.2, Math.min(0.8, width)) * 100) / 100;

export function loadSettings(path: string): SidebarSettings {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object') return { ...DEFAULT_SETTINGS };
    const settings: SidebarSettings = {
      width: 'width' in value && typeof value.width === 'number' && Number.isFinite(value.width) ? clampWidth(value.width) : DEFAULT_SETTINGS.width,
      rendered: 'rendered' in value && typeof value.rendered === 'boolean' ? value.rendered : DEFAULT_SETTINGS.rendered,
    };
    if ('renderedChosen' in value && typeof value.renderedChosen === 'boolean') settings.renderedChosen = value.renderedChosen;
    return settings;
  } catch { return { ...DEFAULT_SETTINGS }; }
}

export function saveSettings(path: string, settings: SidebarSettings): void {
  void writeJsonAtomic(path, settings).catch(() => {});
}
