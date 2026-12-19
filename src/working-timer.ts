import { keyText, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { formatElapsed } from './shared.ts';
import { getWorkingLabel, setWorkingTimerActive, subscribeWorkingLabel } from './working-label.ts';

export default function workingTimer(pi: ExtensionAPI): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let unsubscribe: (() => void) | undefined;

  pi.on('agent_start', (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== 'tui' || timer) return;
    const start = performance.now();
    const key = keyText('app.interrupt').replace(/\bescape\b/g, 'esc');
    const elapsed = () => formatElapsed(performance.now() - start);
    const update = () => {
      const label = getWorkingLabel();
      if (label) {
        ctx.ui.setWorkingMessage(`${label} (${elapsed()}${key ? `, ${key} to interrupt` : ''})`);
        return;
      }
      const hint = key ? ` (${key} to interrupt)` : '';
      ctx.ui.setWorkingMessage(`Working for ${elapsed()}${hint}`);
    };
    setWorkingTimerActive(true);
    update();
    timer = setInterval(update, 1000);
    timer.unref();
    unsubscribe = subscribeWorkingLabel(() => {
      if (timer) update();
    });
  });

  function stop(_event: unknown, ctx: ExtensionContext) {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
    setWorkingTimerActive(false);
    ctx.ui.setWorkingMessage();
  }

  pi.on('agent_end', stop);
  pi.on('session_shutdown', stop);
}
