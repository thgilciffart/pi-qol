import { describe, expect, test } from 'bun:test';
import { getOsc8LinkAtColumn, Markdown, stripTerminalSequences, TuiAltScreen, visibleWidth } from '@earendil-works/pi-tui';
import codeBlocks, { cardBackground, copyTarget, copyUrlFor, highlightShell, isFullscreenActive, installCodeSelection, joinCopiedRows, numberLines, uninstallCodeSelection, installCodeBlocks, renderCodeBlock, uninstallCodeBlocks, type Colorize } from '../src/code-blocks.ts';

// Strips escape sequences, including the copy markers, leaving the visible text.
const strip = (line: string) => stripTerminalSequences(line);
// Tag colours as <name>text</> so assertions read without ANSI codes.
const tag: Colorize = (name, text) => `<${name}>${text}</>`;
const theme = {
  // Dim like Pi does, so the border adds no visible width; assertions strip it.
  codeBlockBorder: (text: string) => `\x1b[2m${text}\x1b[22m`,
  codeBlock: (text: string) => text,
  codeBlockIndent: '  ',
  highlightCode: (code: string, lang?: string) => code.split('\n').map(line => `{${lang}}${line}`),
};

describe('shell highlighting', () => {
  test('colours commands after sudo and pipes, flags, strings, numbers and comments', () => {
    const [comment, du, pipeline] = highlightShell(
      "# ground truth\nsudo du -xsh /\nsudo lsof -nP +L1 | awk '$7 > 10' | head -20",
      tag,
    );
    expect(comment).toBe('<syntaxComment># ground truth</>');
    expect(du).toBe('<syntaxFunction>sudo</> <syntaxFunction>du</> <syntaxType>-xsh</> <text>/</>');
    expect(pipeline).toContain('<syntaxFunction>lsof</> <syntaxType>-nP</> <syntaxType>+L1</>');
    expect(pipeline).toContain("<syntaxOperator>|</> <syntaxFunction>awk</> <syntaxString>'$7 > 10'</>");
    expect(pipeline).toContain('<syntaxFunction>head</> <syntaxType>-20</>');
  });

  test('handles variables, assignments, keywords and command substitution', () => {
    const [line] = highlightShell('FOO=1 if echo $HOME; then x=$(pwd); fi', tag);
    expect(line).toBe('<syntaxVariable>FOO</><syntaxOperator>=</><text>1</> <syntaxKeyword>if</> '
      + '<syntaxFunction>echo</> <syntaxVariable>$HOME</><syntaxOperator>;</> <syntaxKeyword>then</> '
      + '<syntaxVariable>x</><syntaxOperator>=</><syntaxOperator>$(</><syntaxFunction>pwd</><syntaxOperator>)</>'
      + '<syntaxOperator>;</> <syntaxKeyword>fi</>');
  });

  test('keeps line count, continues commands after backslashes and dims console prompts', () => {
    const lines = highlightShell('$ make \\\n  install\n$ ls', tag, 'console');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('<muted>$ </><syntaxFunction>make</> <text>\\</>');
    expect(lines[1]).toBe('  <text>install</>');
    expect(lines[2]).toBe('<muted>$ </><syntaxFunction>ls</>');
  });

  test('an unterminated string colours to the end without breaking lines', () => {
    expect(highlightShell("echo 'a\nb", tag)).toEqual(["<syntaxFunction>echo</> <syntaxString>'a</>", '<syntaxString>b</>']);
  });
});

describe('code block rendering', () => {
  test('frames code with a labelled rule and no raw fences', () => {
    const lines = renderCodeBlock('let x = 1;', 'ts', 20, { theme }).map(stripTerminalSequences);
    expect(lines).toEqual(['─ TS TypeScript ────', '  1  {ts}let x = 1;', '────────────────────']);
    expect(lines.join('\n')).not.toContain('```');
  });

  test('uses the shell highlighter for shell languages when theme colours are available', () => {
    expect(strip(renderCodeBlock('ls', 'bash', 40, { theme, color: tag })[1]!)).toBe('  <syntaxComment>1</>  <syntaxFunction>ls</>');
    expect(strip(renderCodeBlock('ls', 'bash', 40, { theme })[1]!)).toBe('  1  {bash}ls');
  });

  test('wraps long lines inside the indent and drops numbers when too narrow', () => {
    const lines = renderCodeBlock('abcdefghij', undefined, 8, { theme: { ...theme, highlightCode: undefined } });
    expect(lines.slice(1, -1).map(strip)).toEqual(['  abcdef', '  ghij']);
    expect(stripTerminalSequences(lines[0]!)).toBe('────────');
  });
});

describe('line numbers', () => {
  test('right-aligns numbers to the widest one', () => {
    const lines = numberLines(Array.from({ length: 10 }, (_, i) => `l${i + 1}`), 40).map(strip);
    expect(lines[0]).toBe(' 1  l1');
    expect(lines[9]).toBe('10  l10');
  });

  test('gives wrapped continuations a blank gutter so numbers follow source lines', () => {
    expect(numberLines(['abcdefghijklmnopqrst', 'x'], 15).map(strip)).toEqual(['1  abcdefghijkl', '   mnopqrst', '2  x']);
  });

  test('colours numbers like comments when theme colours are available', () => {
    expect(numberLines(['a'], 40, tag).map(strip)).toEqual(['<syntaxComment>1</>  a']);
  });
});

describe('Markdown integration', () => {
  test('installs once, renders framed blocks, and restores Pi rendering', () => {
    const render = () => new Markdown('```bash\nsudo du -xsh /\n```', 0, 0, theme as never).render(200).map(line => stripTerminalSequences(line).trimEnd());
    const before = render();
    expect(before[0]).toBe('```bash');

    expect(installCodeBlocks(Markdown, () => ({ color: tag }))).toBe(true);
    installCodeBlocks(Markdown, () => ({ color: tag }));
    const after = render();
    expect(after[0]).toBe('─  Bash ' + '─'.repeat(71));
    expect(after.at(-1)).toBe('─'.repeat(80));
    expect(after[1]).toBe('  <syntaxComment>1</>  <syntaxFunction>sudo</> <syntaxFunction>du</> <syntaxType>-xsh</> <text>/</>');

    uninstallCodeBlocks(Markdown);
    expect(render()).toEqual(before);
  });
});

describe('card layout', () => {
  const background = { header: '\x1b[48;2;1;1;1m', body: '\x1b[48;2;2;2;2m' };

  test('draws a header bar, padded body rows, and fills every row to the width', () => {
    const lines = renderCodeBlock('ls', 'bash', 30, { theme, background });
    expect(lines.map(stripTerminalSequences)).toEqual([
      '   Bash' + ' '.repeat(22),
      ' '.repeat(30),
      '  1  {bash}ls' + ' '.repeat(17),
      ' '.repeat(30),
    ]);
    expect(lines[0]).toStartWith(background.header);
    for (const line of lines.slice(1)) expect(line).toStartWith(background.body);
    for (const line of lines) expect(line).toContain('\x1b[49m');
  });

  test('restores the card background after highlighter resets', () => {
    const reset = { ...theme, highlightCode: () => ['\x1b[31mx\x1b[0my'] };
    const [, , code] = renderCodeBlock('xy', 'c', 30, { theme: reset, background });
    expect(code).toContain(`\x1b[0m${background.body}y`);
  });

  test('skips the header when the block has no language', () => {
    const lines = renderCodeBlock('a', undefined, 30, { theme, background }).map(stripTerminalSequences);
    expect(lines.map(line => line.trim())).toEqual(['', '1  {undefined}a', '']);
  });

  test('derives a lighter header on dark themes and a darker one on light themes', () => {
    expect(cardBackground('\x1b[48;2;40;40;40m').header).toBe('\x1b[48;2;54;54;54m');
    expect(cardBackground('\x1b[48;2;230;230;230m').header).toBe('\x1b[48;2;216;216;216m');
    expect(cardBackground('\x1b[48;5;236m')).toEqual({ header: '\x1b[48;5;236m', body: '\x1b[48;5;236m' });
  });
});

describe('copying from fullscreen selections', () => {
  const background = { header: '\x1b[48;2;1;1;1m', body: '\x1b[48;2;2;2;2m' };
  const plain = { ...theme, highlightCode: (code: string) => code.split('\n') };

  /** Select from (row, col) to (row, col) on a screen with Pi's real selection code. */
  function copy(screen: string[], start: [number, number], end: [number, number]): string | undefined {
    const tui = Object.create(TuiAltScreen.prototype);
    tui.previousScreen = screen;
    tui.selectionAnchor = { row: start[0], col: start[1] };
    tui.selectionFocus = { row: end[0], col: end[1] };
    return tui.getActiveSelectionText();
  }

  const screen = ['Run this:', ...renderCodeBlock('sudo du -xsh /\n\nls -la', 'bash', 30, { theme: plain, background }), 'after'];

  test('leaves out line numbers, padding, and the header, and restores Pi afterwards', () => {
    const wide: [number, number] = [0, 0];
    const last: [number, number] = [screen.length - 1, 10];
    const before = copy(screen, wide, last)!;
    expect(before).toContain('1  sudo du');

    expect(installCodeSelection(TuiAltScreen)).toBe(true);
    installCodeSelection(TuiAltScreen);
    try {
      expect(copy(screen, wide, last)).toBe('Run this:\nsudo du -xsh /\n\nls -la\nafter');
      // A selection inside the code alone copies only code.
      expect(copy(screen, [3, 0], [5, 29])).toBe('sudo du -xsh /\n\nls -la');
      // Dragging across the gutter alone selects nothing.
      expect(copy(screen, [3, 0], [3, 3])).toBeUndefined();
    } finally {
      uninstallCodeSelection(TuiAltScreen);
    }
    expect(copy(screen, wide, last)).toBe(before);
  });

  test('copies a wrapped line back as one source line with its spaces', () => {
    const source = 'echo alpha beta gamma delta epsilon';
    const lines = renderCodeBlock(source, 'sh', 24, { theme: plain, background });
    expect(lines.length).toBeGreaterThan(5);
    installCodeSelection(TuiAltScreen);
    try {
      expect(copy(lines, [0, 0], [lines.length - 1, 23])).toBe(source);
    } finally {
      uninstallCodeSelection(TuiAltScreen);
    }
  });

  test('works end to end through Pi markdown rendering with padding', () => {
    const md = 'Run:\n\n```bash\nsudo lsof -nP +L1 | awk \'{print $1}\' | sort -rn | head -20\n```\n\nDone.';
    installCodeBlocks(Markdown, () => ({ background }));
    installCodeSelection(TuiAltScreen);
    try {
      const lines = new Markdown(md, 1, 0, plain as never).render(40);
      expect(copy(lines, [0, 0], [lines.length - 1, 39])).toBe(
        " Run:\n\nsudo lsof -nP +L1 | awk '{print $1}' | sort -rn | head -20\n\n Done.");
    } finally {
      uninstallCodeSelection(TuiAltScreen);
      uninstallCodeBlocks(Markdown);
    }
  });

  test('keeps text unchanged when rows do not line up with the selection', () => {
    expect(joinCopiedRows('a\nb', [{ skip: true }])).toBe('a\nb');
    expect(joinCopiedRows('', [{ skip: true }])).toBeUndefined();
  });
});

describe('copy button', () => {
  const background = { header: '\x1b[48;2;1;1;1m', body: '\x1b[48;2;2;2;2m' };

  test('puts a clickable copy link at the right of the header', () => {
    const code = 'sudo du -xsh /';
    const [header] = renderCodeBlock(code, 'bash', 40, { theme, background, copyUrl: copyUrlFor });
    const text = strip(header!);
    expect(text).toBe('   Bash' + ' '.repeat(24) + '⧉ Copy  ');
    expect(visibleWidth(header!)).toBe(40);
    const url = getOsc8LinkAtColumn(header!, text.indexOf('Copy'));
    expect(url).toBe(copyUrlFor(code));
    expect(copyTarget(url!)).toEqual({ code });
    // The language label is not part of the link.
    expect(getOsc8LinkAtColumn(header!, 3)).toBeUndefined();
  });

  test('shows the button on blocks without a language and hides it when too narrow', () => {
    expect(strip(renderCodeBlock('x', undefined, 30, { theme, background, copyUrl: copyUrlFor })[0]!).trim()).toBe('⧉ Copy');
    expect(strip(renderCodeBlock('x', 'typescript', 12, { theme, background, copyUrl: copyUrlFor })[0]!)).not.toContain('Copy');
  });

  test('a click on the link copies the code through Pi; other links still open', async () => {
    const opened: string[] = [];
    const copied: string[] = [];
    const screen = Object.create(TuiAltScreen.prototype);
    screen.openUrl = (url: string) => opened.push(url);
    screen.copyTextToClipboard = async (text: string) => { copied.push(text); return true; };
    installCodeSelection(TuiAltScreen);
    try {
      // The first frame hooks the screen's link handler; the fake screen cannot finish drawing.
      try { screen.doRender(); } catch { /* expected */ }
      expect(isFullscreenActive()).toBe(true);
      screen.openUrl(copyUrlFor('echo hi'));
      screen.openUrl('https://example.com');
      await Promise.resolve();
      expect(copied).toEqual(['echo hi']);
      expect(opened).toEqual(['https://example.com']);
    } finally {
      uninstallCodeSelection(TuiAltScreen);
    }
    expect(isFullscreenActive()).toBe(false);
    screen.openUrl(copyUrlFor('echo hi'));
    expect(opened).toHaveLength(2);
  });

  test('non-copy links are not copy targets', () => {
    expect(copyTarget('https://example.com')).toBeUndefined();
    expect(copyTarget('pi-qol-copy:missing')).toEqual({ code: undefined });
  });
});

test('a code block is highlighted once, however often it is re-wrapped to a new width', () => {
  let calls = 0;
  const counting = { ...theme, highlightCode: (code: string) => { calls++; return code.split('\n'); } };
  for (const width of [40, 39, 38, 40, 30]) renderCodeBlock('const a = 1;\nconst b = 2;', 'ts', width, { theme: counting });
  expect(calls).toBe(1);
  renderCodeBlock('const a = 1;\nconst b = 3;', 'ts', 40, { theme: counting });
  expect(calls).toBe(2);
});

describe('code language headers', () => {
  const background = cardBackground('\x1b[48;2;30;30;30m');
  test('normalizes names without changing the highlighting or copy input', () => {
    for (const [fence, title] of [['py', ' Python'], ['python', ' Python'], ['JS', 'JS JavaScript'],
      ['ts', 'TS TypeScript'], ['cpp', ' C++'], ['csharp', ' C#'], ['MyDSL', 'MyDSL']]) {
      const [header, , code] = renderCodeBlock('sample', fence + ' title=example', 40, { theme, background, copyUrl: copyUrlFor });
      expect(strip(header)).toContain(title);
      expect(strip(code)).toContain('{' + fence + '}sample');
      expect(copyTarget(getOsc8LinkAtColumn(header, 35) ?? '')?.code).toBe('sample');
    }
  });

  test('uses full-size text badges, restores the header background and adapts contrast', () => {
    for (const [label, badge, colour, lightColour] of [['js', 'JS', 220, 94], ['ts', 'TS', 75, 25]]) {
      for (const light of [false, true]) {
        const bg = cardBackground(light ? '\x1b[48;2;230;230;230m' : '\x1b[48;2;40;40;40m');
        const [header] = renderCodeBlock('x', label, 40, { theme, background: bg, copyUrl: copyUrlFor });
        expect(header).toContain(`\x1b[22;1m\x1b[48;5;${colour};38;5;16m${badge}\x1b[49m${bg.header}\x1b[38;5;${light ? lightColour : colour}m`);
        expect(visibleWidth(header)).toBe(40);
        expect(copyTarget(getOsc8LinkAtColumn(header, 35) ?? '')?.code).toBe('x');
      }
    }
  });

  test('keeps the copy target when only the alias fits and bounds long labels', () => {
    const style = { theme, background, copyUrl: copyUrlFor };
    expect(strip(renderCodeBlock('x', 'ts', 12, style)[0])).toContain('ts  ⧉ Copy');
    for (const width of [1, 2, 5, 12, 20, 30]) {
      for (const label of ['typescript', 'unknown-language-with-long-name', '文'.repeat(25)]) {
        for (const options of [style, { theme }]) {
          expect(visibleWidth(renderCodeBlock('x', label, width, options)[0])).toBeLessThanOrEqual(width);
        }
      }
    }
  });
});

describe('extension lifecycle isolation', () => {
  function mockExtension() {
    const handlers = new Map<string, ((event: unknown, ctx: unknown) => void)[]>();
    const pi = {
      on(event: string, handler: (event: unknown, ctx: unknown) => void) {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
    };
    const emit = (event: string, ctx: unknown) => {
      for (const handler of handlers.get(event) ?? []) handler({ type: event }, ctx);
    };
    return { pi: pi as never, emit };
  }

  test('standby reloads and headless subagent sessions never clobber or uninstall the TUI card renderer', () => {
    const main = mockExtension();
    const standby = mockExtension();
    const headless = mockExtension();
    const tuiTheme = {
      appearance: 'dark',
      fg: (_color: string, text: string) => text,
      bold: (text: string) => text,
      italic: (text: string) => text,
      getBgAnsi: () => '\x1b[48;2;40;40;40m',
    };
    let invalidated = 0;
    const tuiCtx = {
      hasUI: true,
      mode: 'tui',
      ui: {
        theme: tuiTheme,
        setWidget: (_id: string, factory?: (tui: { invalidate(): void; requestRender(force?: boolean): void }) => unknown) => {
          factory?.({ invalidate: () => { invalidated++; }, requestRender: () => {} });
        },
      },
    };
    const printCtx = { hasUI: false, mode: 'print', ui: {} };
    const render = () => new Markdown('```py\nimport math\n```', 0, 0, theme as never).render(40);

    try {
      codeBlocks(main.pi);
      // Loading alone does not patch Markdown before a TUI session starts.
      expect(strip(render()[0]!).trimEnd()).toBe('```py');

      main.emit('session_start', tuiCtx);
      expect(invalidated).toBe(1);
      const cardHeader = render()[0]!;
      expect(cardHeader).toContain('\x1b[48;2;54;54;54m');
      expect(strip(cardHeader)).not.toContain('─');

      // A standby resource loader (never receives session_start) must not overwrite the card renderer.
      codeBlocks(standby.pi);
      expect(render()[0]).toBe(cardHeader);

      // A headless subagent running session_start + session_shutdown must not clobber or uninstall it either.
      codeBlocks(headless.pi);
      headless.emit('session_start', printCtx);
      expect(render()[0]).toBe(cardHeader);
      headless.emit('session_shutdown', printCtx);
      expect(render()[0]).toBe(cardHeader);

      // Shutting down the owning TUI session restores Pi's native rendering.
      main.emit('session_shutdown', tuiCtx);
      expect(strip(render()[0]!).trimEnd()).toBe('```py');
    } finally {
      uninstallCodeBlocks(Markdown);
      uninstallCodeSelection(TuiAltScreen);
    }
  });
});
