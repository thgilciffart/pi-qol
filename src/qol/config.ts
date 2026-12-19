import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile as readFileAsync } from 'node:fs/promises';
import { dirname } from 'node:path';
import { errorMessage, writeJsonAtomic } from '../shared.ts';
import { DOMAINS, FEATURES, featuresForDomain, isFeatureId, type DomainId, type FeatureId } from './features.ts';

/** Stores overrides of the bundled defaults. */
export interface QolConfig {
  version: 1;
  features: Partial<Record<FeatureId, boolean>>;
}

export function defaultQolConfig(): QolConfig {
  return { version: 1, features: {} };
}

export function cloneQolConfig(config: QolConfig): QolConfig {
  return { version: 1, features: { ...config.features } };
}

function fail(message: string): never {
  throw new Error(`pi-qol settings: ${message}`);
}

export function validateQolConfig(value: unknown): QolConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('the file must be a JSON object.');
  const input = value as Record<string, unknown>;
  if (input.version !== undefined && input.version !== 1) fail(`unsupported version ${JSON.stringify(input.version)}; expected 1.`);
  const raw = input.features === undefined ? {} : input.features;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('"features" must map feature names to true or false.');
  const features: Partial<Record<FeatureId, boolean>> = {};
  for (const [key, enabled] of Object.entries(raw as Record<string, unknown>)) {
    if (!isFeatureId(key)) {
      fail(`"features.${key}" is not a bundled feature. Choose: ${FEATURES.map(feature => feature.id).join(', ')}.`);
    }
    if (typeof enabled !== 'boolean') fail(`"features.${key}" must be true or false.`);
    features[key] = enabled;
  }
  return { version: 1, features };
}

export type QolLoadResult =
  | { status: 'missing'; config: QolConfig }
  | { status: 'ok'; config: QolConfig }
  | { status: 'invalid'; config: QolConfig; error: string };

function parse(content: string): QolLoadResult {
  try {
    let parsed: unknown;
    try { parsed = JSON.parse(content); }
    catch (error) { fail(`invalid JSON (${errorMessage(error)}).`); }
    return { status: 'ok', config: validateQolConfig(parsed) };
  } catch (error) {
    return { status: 'invalid', config: defaultQolConfig(), error: errorMessage(error) };
  }
}

function readError(path: string, error: unknown): QolLoadResult {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing', config: defaultQolConfig() };
  return { status: 'invalid', config: defaultQolConfig(), error: `cannot read ${path}: ${errorMessage(error)}` };
}

export async function loadQolConfig(path: string): Promise<QolLoadResult> {
  try { return parse(await readFileAsync(path, 'utf8')); }
  catch (error) { return readError(path, error); }
}

/** Extension load is synchronous, so the enabled features must be read synchronously. */
export function loadQolConfigSync(path: string): QolLoadResult {
  try { return parse(readFileSync(path, 'utf8')); }
  catch (error) { return readError(path, error); }
}

/** Returns the backup path when an existing invalid file was copied aside. */
export async function saveQolConfig(path: string, config: QolConfig, options: { backupExisting?: boolean } = {}): Promise<string | undefined> {
  const validated = validateQolConfig(config);
  await mkdir(dirname(path), { recursive: true });
  let backup: string | undefined;
  if (options.backupExisting) {
    const target = `${path}.invalid-${Date.now()}`;
    try { await copyFile(path, target); backup = target; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  await writeJsonAtomic(path, validated);
  return backup;
}

export function expandFeatures(config: QolConfig): Record<FeatureId, boolean> {
  const expanded = {} as Record<FeatureId, boolean>;
  for (const feature of FEATURES) expanded[feature.id] = isFeatureEnabled(config, feature.id);
  return expanded;
}

export function storeFeatures(expanded: Record<FeatureId, boolean>): QolConfig {
  const config = defaultQolConfig();
  for (const feature of FEATURES) setFeatureEnabled(config, feature.id, expanded[feature.id]);
  return config;
}

export function sameFeatures(a: QolConfig, b: QolConfig): boolean {
  const left = expandFeatures(a);
  const right = expandFeatures(b);
  return FEATURES.every(feature => left[feature.id] === right[feature.id]);
}

export const OPT_IN_FEATURES: readonly FeatureId[] = ['autocomplete'];

function enabledByDefault(feature: FeatureId): boolean {
  return !OPT_IN_FEATURES.includes(feature);
}

export function isFeatureEnabled(config: QolConfig, feature: FeatureId): boolean {
  return config.features[feature] ?? enabledByDefault(feature);
}

/** Returns whether anything changed. */
export function setFeatureEnabled(config: QolConfig, feature: FeatureId, enabled: boolean): boolean {
  if (isFeatureEnabled(config, feature) === enabled) return false;
  if (enabled === enabledByDefault(feature)) delete config.features[feature];
  else config.features[feature] = enabled;
  return true;
}

/** Returns whether anything changed. */
export function setDomainEnabled(config: QolConfig, domain: DomainId, enabled: boolean): boolean {
  let changed = false;
  for (const feature of featuresForDomain(domain)) changed = setFeatureEnabled(config, feature.id, enabled) || changed;
  return changed;
}

export function describeFeatures(config: QolConfig, path: string, loadError?: string): string {
  const expanded = expandFeatures(config);
  const enabled = FEATURES.filter(feature => expanded[feature.id]).length;
  const lines = [`pi-qol: ${enabled} of ${FEATURES.length} features on`];
  for (const domain of DOMAINS) {
    const states = featuresForDomain(domain.id)
      .map(feature => `${feature.label} ${expanded[feature.id] ? 'on' : 'off'}`);
    lines.push(`${domain.label}: ${states.join(', ')}`);
  }
  if (loadError) lines.push(`Bad settings file: ${loadError} Showing defaults.`);
  lines.push(`Settings: ${path}`);
  lines.push('Commands: /qol, /qol on|off <feature>, /qol on|off domain:<name>, /qol reset');
  return lines.join('\n');
}
