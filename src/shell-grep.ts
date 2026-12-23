import { parse, type SimpleCommand, type Word, type TimeClause, type Redirect, type WordPart } from '@aliou/sh';

// Preserve argument positions without guessing the result of shell expansions.
function word({ parts }: { parts: WordPart[] }): string {
  return parts.map(part => {
    switch (part.type) {
      case 'Literal': case 'SglQuoted': case 'AnsiC': return part.value;
      case 'DblQuoted': return word(part);
      default: return '\0';
    }
  }).join('');
}

// Options that consume the following word before the wrapped command.
const wrappers = new Map([
  ['sudo', /^(-[ughpCDrtT]|--(user|group|host|prompt|chdir|chroot|role|type|command-timeout))$/],
  ['env', /^(-[uC]|--unset|--chdir)$/],
  ['xargs', /^(-[aEdILnPs]|--(arg-file|delimiter|eof|replace|max-lines|max-args|max-procs|max-chars))$/],
  ['timeout', /^(-[ks]|--signal|--kill-after)$/],
  ['time', /^(-[fo]|--format|--output)$/],
  ['nice', /^(-n|--adjustment)$/],
  ['stdbuf', /^(-[ioe]|--input|--output|--error)$/],
  ['exec', /^-a$/], ['command', null], ['nohup', null], ['builtin', null], ['setsid', null],
]);

function invokesGrep(args: string[], stdin?: string): boolean {
  let i = 0;
  while (i < args.length) {
    const name = args[i++].split('/').pop()!;
    if (/^(e|f|z)?grep$/.test(name)) return true;
    if (name === 'eval') return hasShellGrep(args.slice(args[i] === '--' ? i + 1 : i).join(' '));
    if (name === 'find') {
      return args.some((arg, index) => /^-(exec|ok)(dir)?$/.test(arg) && invokesGrep(args.slice(index + 1)));
    }
    if (/^(ba|da|k|z)?sh$/.test(name)) {
      while (args[i]?.startsWith('-')) {
        const option = args[i++];
        if (/^-[^-]*c/.test(option)) return hasShellGrep(args[i] ?? '');
        if (option === '--') break;
        if (option === '-o' || option === '-O') i++;
      }
      return i === args.length && !!stdin && hasShellGrep(stdin);
    }
    if (!wrappers.has(name)) return false;
    const takesValue = wrappers.get(name);
    while (args[i]?.startsWith('-')) {
      const option = args[i++];
      if (option === '--') break;
      if (name === 'env' && (option === '-S' || option === '--split-string')) {
        return hasShellGrep(args[i] ?? '');
      }
      if (name === 'command' && /^-[p]*[vV]/.test(option)) return false;
      if (takesValue?.test(option)) i++;
    }
    if (name === 'timeout') i++;
    if (name === 'env' || name === 'sudo') while (/^[\w]+=/.test(args[i])) i++;
  }
  return false;
}

type Edit = { start: number; end: number; text: string };

// Only replace a contiguous command/option prefix. Keep the original shell quoting.
function replacement(script: string, words: Word[], args: string[]): Edit | undefined {
  const [name] = args;
  if (!/^[ef]?grep$/.test(name)) return;
  let flags = name === 'egrep' ? 'E' : name === 'fgrep' ? 'F' : '';
  let i = 1;
  while (/^-[EFivn]+$/.test(args[i])) flags += args[i++].slice(1);
  if (flags.includes('E') && flags.includes('F')) return;

  const pattern = args[i];
  if (!pattern || pattern.startsWith('-') || /[\0\n]/.test(pattern)) return;
  // BRE treats these operators as literals. Backreferences and GNU escapes
  // also differ from ripgrep's regex dialect.
  if (!flags.includes('F')) {
    if (pattern.includes('\\') || pattern.includes('(?') || pattern.includes('[:')) return;
    if (!flags.includes('E') && /[+?{}()|]/.test(pattern)) return;
  }
  const start = words[0].pos.offset;
  const end = words[i].end.offset;
  const prefix = script.slice(start, words[i].pos.offset);
  if (!/^[ef]?grep(?:[ \t]+-[EFivn]+)*[ \t]+$/.test(prefix)) return;
  const raw = script.slice(words[i].pos.offset, end);
  if (raw !== `'${pattern}'` && raw !== `"${pattern}"` && !/^[\w.:/@%,-]+$/.test(raw)) return;

  const files = args.slice(i + 1);
  if (files.some(file => !/^[\w./@%,-]+$/.test(file) || /^-.|(^|\/)\.{1,2}$|\/$/.test(file))) return;
  const options = flags.replace(/E/g, '');
  // Explicit stdin prevents rg falling back to searching the working directory.
  const source = files.length ? ' --max-depth 0' : '';
  const text = `rg --no-config${source}${options ? ' -' + options : ''} ${raw}${files.length ? '' : ' -'}`;
  return { start, end, text };
}

type Rewrite = (words: Word[], args: string[]) => boolean;

function visit(node: unknown, rewrite?: Rewrite, timed = false): boolean {
  if (!node || typeof node !== 'object') return false;
  if ('type' in node && node.type === 'TimeClause') {
    // The parser leaves time's -p flag in the following command.
    return visit((node as TimeClause).command.command, undefined, true);
  }
  if ('type' in node && node.type === 'SimpleCommand') {
    const { words = [], redirects, assignments } = node as SimpleCommand;
    const input = redirects?.find((r: Redirect) => r.heredoc || r.op === '<<<');
    const args = words.map(word);
    if (timed && args[0] === '-p') args.shift();
    if (invokesGrep(args, input && word(input.heredoc ?? input.target))) {
      if (assignments?.length || !rewrite?.(words, args)) return true;
    }
  }
  // Nested scripts and substitutions can have offsets relative to their own source.
  if ('type' in node && node.type === 'Word') rewrite = undefined;
  return Object.values(node).some(child => visit(child, rewrite));
}

export function hasShellGrep(script: string): boolean {
  return checkShellGrep(script, false) === null;
}

// null blocks the entire call, including any earlier rewritable pipeline stages.
export function checkShellGrep(script: string, rewrite = true): string | null {
  if (!script.includes('grep') && !/['"\\]/.test(script)) return script;
  try {
    const { ast, errors } = parse(script, { recoverErrors: true });
    const edits: Edit[] = [];
    const blocked = visit(ast, (words, args) => {
      if (!rewrite || errors?.length) return false;
      const edit = replacement(script, words, args);
      if (!edit) return false;
      edits.push(edit);
      return true;
    });
    if (blocked) return null;
    for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
      script = script.slice(0, start) + text + script.slice(end);
    }
    return script;
  } catch {
    // An unsupported shell construct shouldn't block an unrelated command.
    return script;
  }
}
