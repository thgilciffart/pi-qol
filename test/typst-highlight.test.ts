import { describe, expect, test } from 'bun:test';
import { highlightTypst } from '../src/typst-highlight.ts';
import { renderCodeBlock, type Colorize } from '../src/code-blocks.ts';

const tag: Colorize = (name, text) => `<${name}>${text}</>`;
const one = (source: string) => highlightTypst(source, tag)[0];

describe('Typst highlighting', () => {
  test('statements colour keywords, functions, named arguments, strings and units', () => {
    expect(one('#set page(paper: "a4", margin: 2cm)')).toBe('<syntaxKeyword>#set</> <syntaxFunction>page</>'
      + '<syntaxOperator>(</><syntaxVariable>paper</><syntaxOperator>:</> <syntaxString>"a4"</><syntaxOperator>,</> '
      + '<syntaxVariable>margin</><syntaxOperator>:</> <syntaxNumber>2cm</><syntaxOperator>)</>');
  });

  test('a statement ends at the line end and markup resumes', () => {
    const [statement, text] = highlightTypst('#let x = 1\nplain words', tag);
    expect(statement).toBe('<syntaxKeyword>#let</> <text>x</> <syntaxOperator>=</> <syntaxNumber>1</>');
    expect(text).toBe('<text>plain words</>');
  });

  test('markup colours headings, strong, emphasis, raw, math, labels, references and comments', () => {
    expect(one('== Intro')).toBe('<syntaxKeyword>==</><syntaxKeyword> Intro</>');
    expect(one('a *b* _c_ `d` $x^2$')).toBe('<text>a </><syntaxOperator>*</><strong>b</><syntaxOperator>*</> '
      + '<syntaxOperator>_</><emphasis>c</><syntaxOperator>_</> <syntaxString>`d`</> <syntaxNumber>$x^2$</>');
    expect(one('see @intro <intro> // done')).toBe('<text>see </><syntaxVariable>@intro</> '
      + '<syntaxVariable><intro></> <syntaxComment>// done</>');
  });

  test('content blocks inside code return to markup, across lines', () => {
    const lines = highlightTypst('#table(\n  columns: (auto, 1fr),\n  [*Name*], [x],\n)\nafter', tag);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toBe('<syntaxFunction>#table</><syntaxOperator>(</>');
    expect(lines[1]).toBe('  <syntaxVariable>columns</><syntaxOperator>:</> <syntaxOperator>(</><syntaxNumber>auto</>'
      + '<syntaxOperator>,</> <syntaxNumber>1fr</><syntaxOperator>)</><syntaxOperator>,</>');
    expect(lines[2]).toBe('  <syntaxOperator>[</><syntaxOperator>*</><strong>Name</><syntaxOperator>*</><syntaxOperator>]</>'
      + '<syntaxOperator>,</> <syntaxOperator>[</><text>x</><syntaxOperator>]</><syntaxOperator>,</>');
    expect(lines[4]).toBe('<text>after</>');
  });

  test('embedded expressions chain fields, arguments and content', () => {
    expect(one('#it.body and #emph[hi] then #f(1)')).toBe('<syntaxVariable>#it</><syntaxOperator>.</><syntaxVariable>body</>'
      + '<text> and </><syntaxFunction>#emph</><syntaxOperator>[</><text>hi</><syntaxOperator>]</><text> then </>'
      + '<syntaxFunction>#f</><syntaxOperator>(</><syntaxNumber>1</><syntaxOperator>)</>');
  });

  test('list markers and escapes', () => {
    const [a, b, c] = highlightTypst('- one\n+ two\n\\#no', tag);
    expect(a).toBe('<syntaxOperator>-</><text> one</>');
    expect(b).toBe('<syntaxOperator>+</><text> two</>');
    expect(c).toBe('<syntaxOperator>\\#</><text>no</>');
  });

  test('code blocks labelled typst or typ use it', () => {
    const theme = { codeBlockBorder: (t: string) => t, codeBlock: (t: string) => t, highlightCode: (c: string) => c.split('\n') };
    for (const lang of ['typst', 'typ']) {
      expect(renderCodeBlock('#set x', lang, 60, { theme, color: tag }).join('\n')).toContain('<syntaxKeyword>#set</>');
    }
  });
});
