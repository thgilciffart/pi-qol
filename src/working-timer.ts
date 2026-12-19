import { keyText, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { formatElapsed } from './shared.ts';

export default function workingTimer(pi: ExtensionAPI): void {
  let timer: ReturnType<typeof setInterval> | undefined;

  pi.on('agent_start', (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== 'tui' || timer) return;
    const start = performance.now();
    const key = keyText('app.interrupt').replace(/\bescape\b/g, 'esc');
    const hint = key ? ` (${key} to interrupt)` : '';
    const update = () => ctx.ui.setWorkingMessage(`Working for ${formatElapsed(performance.now() - start)}${hint}`);
    update();
    timer = setInterval(update, 1000);
    timer.unref();
  });

  function stop(_event: unknown, ctx: ExtensionContext) {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    ctx.ui.setWorkingMessage();
  }

  pi.on('agent_end', stop);
  pi.on('session_shutdown', stop);
}
