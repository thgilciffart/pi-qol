import { join } from 'node:path';
import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import ephemeral from './src/ephemeral.ts';
import betterExport from './src/export/index.ts';
import workingTimer from './src/working-timer.ts';
import latex from './src/latex.ts';
import richMarkdown from './src/rich-markdown.ts';
import metrics from './src/metrics.ts';
import autocomplete from './src/autocomplete.ts';
import goal from './src/goal.ts';
import tasks from './src/tasks/index.ts';
import threads from './src/threads.ts';
import navigator from './src/navigator.ts';
import trim from './src/trim.ts';
import preview from './src/sidebar/index.ts';
import autoName from './src/auto-name.ts';
import continueTurn from './src/continue.ts';
import thinking from './src/thinking.ts';
import askQuestions from './src/ask-questions/index.ts';
import statusLine from './src/status-line/index.ts';
import plugins from './src/plugins/index.ts';
import modernTools from './src/modern-tools.ts';
import codeBlocks from './src/code-blocks.ts';
import qolCommand from './src/qol/index.ts';
import { isFeatureEnabled, loadQolConfigSync } from './src/qol/config.ts';
import { FEATURES, type FeatureId } from './src/qol/features.ts';
import { createCommandRegistry, wrapCommandRegistration } from './src/qol/registry.ts';

const MODULES: Record<FeatureId, (pi: ExtensionAPI) => void> = {
  ephemeral,
  export: betterExport,
  metrics,
  latex,
  markdown: richMarkdown,
  'working-timer': workingTimer,
  goal,
  tasks,
  autocomplete,
  threads,
  navigator,
  trim,
  preview,
  'auto-name': autoName,
  continue: continueTurn,
  thinking,
  'ask-questions': askQuestions,
  'status-line': statusLine,
  plugins,
  'modern-tools': modernTools,
  'code-blocks': codeBlocks,
};

export interface QolExtensionOptions {
  configPath?: string;
}

const SIDE_CHAT_LOAD_GUARD = Symbol.for('pi-qol:loading-side-chat');

/** Disabled features never register. /qol always registers. */
export default function qol(pi: ExtensionAPI, options: QolExtensionOptions = {}): void {
  if ((globalThis as Record<symbol, unknown>)[SIDE_CHAT_LOAD_GUARD]) return;
  const configPath = options.configPath ?? join(getAgentDir(), 'pi-qol', 'qol.json');
  const loaded = loadQolConfigSync(configPath);
  const registry = createCommandRegistry();
  for (const feature of FEATURES) {
    if (!isFeatureEnabled(loaded.config, feature.id)) continue;
    MODULES[feature.id](wrapCommandRegistration(pi, feature.id, registry));
  }
  qolCommand(pi, {
    configPath,
    registry,
    loadError: loaded.status === 'invalid' ? loaded.error : undefined,
  });
}
