import { parse, type SimpleCommand, type TimeClause, type Redirect, type WordPart } from '@aliou/sh';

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

function visit(node: unknown, timed = false): boolean {
  if (!node || typeof node !== 'object') return false;
  if ('type' in node && node.type === 'TimeClause') {
    // The parser leaves time's -p flag in the following command.
    return visit((node as TimeClause).command.command, true);
  }
  if ('type' in node && node.type === 'SimpleCommand') {
    const { words, redirects } = node as SimpleCommand;
    const input = redirects?.find((r: Redirect) => r.heredoc || r.op === '<<<');
    const args = words?.map(word) ?? [];
    if (timed && args[0] === '-p') args.shift();
    if (invokesGrep(args, input && word(input.heredoc ?? input.target))) return true;
  }
  // Includes substitutions in arguments, assignments and unquoted heredocs.
  return Object.values(node).some(child => visit(child));
}

export function hasShellGrep(script: string): boolean {
  if (!script.includes('grep') && !/['"\\]/.test(script)) return false;
  try {
    return visit(parse(script, { recoverErrors: true }).ast);
  } catch {
    // An unsupported shell construct shouldn't block an unrelated command.
    return false;
  }
}
