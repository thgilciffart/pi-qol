import { describe, expect, test } from 'bun:test';
import { Markdown, stripTerminalSequences } from '@earendil-works/pi-tui';
import { highlightShell, installCodeBlocks, renderCodeBlock, uninstallCodeBlocks, type Colorize } from '../src/code-blocks.ts';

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
    expect(lines).toEqual(['─ ts ───────────────', '  {ts}let x = 1;', '────────────────────']);
    expect(lines.join('\n')).not.toContain('```');
  });

  test('uses the shell highlighter for shell languages when theme colours are available', () => {
    expect(renderCodeBlock('ls', 'bash', 40, { theme, color: tag })[1]).toBe('  <syntaxFunction>ls</>');
    expect(renderCodeBlock('ls', 'bash', 40, { theme })[1]).toBe('  {bash}ls');
  });

  test('wraps long lines inside the indent', () => {
    const lines = renderCodeBlock('abcdefghij', undefined, 8, { theme: { ...theme, highlightCode: undefined } });
    expect(lines.slice(1, -1)).toEqual(['  abcdef', '  ghij']);
    expect(stripTerminalSequences(lines[0]!)).toBe('────────');
  });
});

describe('Markdown integration', () => {
  test('installs once, renders framed blocks, and restores Pi rendering', () => {
    const render = () => new Markdown('```bash\nsudo du -xsh /\n```', 0, 0, theme as never).render(80).map(line => stripTerminalSequences(line).trimEnd());
    const before = render();
    expect(before[0]).toBe('```bash');

    expect(installCodeBlocks(Markdown, () => tag)).toBe(true);
    installCodeBlocks(Markdown, () => tag);
    const after = render();
    expect(after[0]).toBe('─ bash ' + '─'.repeat(73));
    expect(after.at(-1)).toBe('─'.repeat(80));
    expect(after[1]).toBe('  <syntaxFunction>sudo</> <syntaxFunction>du</> <syntaxType>-xsh</> <text>/</>');

    uninstallCodeBlocks(Markdown);
    expect(render()).toEqual(before);
  });
});
