import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import open from 'open';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { errorMessage } from '../shared.ts';
import { nativeExport } from './native-export.ts';
import { parseOptions } from './options.ts';
import { exportFilename, resolveTarget, TEMP_EXPORT_ROOT } from './target.ts';
import { transformHtml } from './transform.ts';

const IN_MEMORY_SESSION = 'Export needs a saved session. This one is not saved to a file.';
const TEMPORARY = `Temporary folder (${TEMP_EXPORT_ROOT})`;

async function offerToOpen(target: string, ctx: ExtensionCommandContext): Promise<void> {
  if (!ctx.hasUI || !await ctx.ui.confirm('Open export?', 'Open it in your browser?')) return;
  try {
    await open(pathToFileURL(target).href, { wait: false });
  } catch (error) {
    ctx.ui.notify(`Export saved. Could not open the browser: ${errorMessage(error)}`, 'warning');
  }
}

export async function exportCommand(pi: ExtensionAPI, args: string, ctx: ExtensionCommandContext): Promise<void> {
  let staging: string | undefined;
  let tempDirectory: string | undefined;
  let published = false;
  try {
    // Pi's exporter reads saved entries, so this works mid-turn.
    if (!ctx.sessionManager.getSessionFile()) throw new Error(IN_MEMORY_SESSION);
    const options = parseOptions(args);
    if (options.redact && !ctx.hasUI) throw new Error('--redact needs the interactive UI.');
    const filename = exportFilename(options);
    const choice = ctx.hasUI ? await ctx.ui.select('Save export to', ['Requested path', TEMPORARY]) : undefined;
    if (ctx.hasUI && choice === undefined) return;
    if (choice === TEMPORARY) tempDirectory = await mkdtemp(join(TEMP_EXPORT_ROOT, 'pi-better-export-'));
    const target = tempDirectory ? join(tempDirectory, basename(filename)) : await resolveTarget(filename, ctx);
    if (!target) return;

    // Stage next to the target so the final rename is atomic.
    await mkdir(dirname(target), { recursive: true });
    staging = await mkdtemp(join(dirname(target), '.pi-better-export-'));
    const temporary = join(staging, 'session.html');
    await nativeExport(pi, ctx, temporary);
    const html = await transformHtml(await readFile(temporary, 'utf8'), options, ctx);
    if (html === undefined) return;
    await writeFile(temporary, html, 'utf8');
    await rename(temporary, target);
    published = true;

    ctx.ui.notify(`Exported to ${target}`, 'info');
    await offerToOpen(target, ctx);
  } catch (error) {
    ctx.ui.notify(`Export failed: ${errorMessage(error)}`, 'error');
  } finally {
    const cleanup = tempDirectory && !published ? tempDirectory : staging;
    if (cleanup) await rm(cleanup, { recursive: true, force: true });
  }
}

export default function betterExport(pi: ExtensionAPI): void {
  pi.registerCommand('better-export', {
    description: 'Export the session as HTML (--conversation, --redact, --share)',
    handler: (args, ctx) => exportCommand(pi, args, ctx),
  });
}
