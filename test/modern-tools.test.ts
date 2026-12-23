import { expect, test } from 'bun:test';
import modernTools from '../src/modern-tools.ts';
import { hasShellGrep } from '../src/shell-grep.ts';

test.each([
  "A=1 '/usr/bin/grep' x", 'g"re"p x', 'echo x | egrep x', 'true && fgrep x',
  'false || zgrep x', 'echo ok; grep x', 'echo "$(grep x)"', 'echo `grep x`',
  'diff <(grep x a) b', 'cat <<EOF\n$(grep x)\nEOF', "bash <<'EOF'\ngrep x\nEOF",
  'sudo -u root env LC_ALL=C timeout -k 1 5 command -- grep x',
  'time -p grep x', '/usr/bin/time -f %e grep x', 'eval -- grep x', 'env -S "grep x"',
  'xargs -0 -n 1 grep foo', 'find . -exec grep -n x {} \\;',
  "find . -execdir sh -c 'grep x \"$1\"' _ {} +", "bash -lc 'echo ok; grep x'",
  "eval 'cat file | grep x'", "printf x | /usr/bin/grep x",
])('blocks %s', command => expect(hasShellGrep(command)).toBe(true));

test.each([
  'git grep foo', 'sudo git grep foo', 'rg grep', "rg 'x | grep y'", 'pgrep foo',
  'ssh host grep x', "ssh host 'bash -c \"grep x\"'", "echo '$(grep x)'",
  'command -v grep', 'echo grep # grep x', 'cat <<EOF\ngrep x\nEOF',
  "cat <<'EOF'\n$(grep x)\nEOF", 'find . -name grep', 'xargs -I grep echo grep',
  "bash -c 'echo grep'", 'ast-grep run -p grep', 'grepper x',
])('allows %s', command => expect(hasShellGrep(command)).toBe(false));

function handlers(active: string[]) {
  const events: Record<string, Function> = {};
  modernTools({ on: (event: string, handler: Function) => { events[event] = handler; }, getActiveTools: () => active } as never);
  return events;
}

test('adds only visible tools and preserves custom prompt sections', () => {
  const options = {
    customPrompt: 'custom', selectedTools: ['grep', 'find', 'read'], hiddenTools: ['find'],
    sections: { tool_preferences: 'Existing' },
  };
  handlers([]).before_agent_start({ systemPromptOptions: options });
  expect(options.sections.tool_preferences).toBe("Existing\nPrefer Pi's built-in tools: grep.");
  const sections = {};
  handlers([]).before_agent_start({ systemPromptOptions: { ...options, selectedTools: ['read'], sections } });
  expect(sections).toEqual({});
});

test('bash-only sessions get usable suggestions and only bash calls are blocked', () => {
  const events = handlers(['bash']);
  const sections: Record<string, string> = {};
  events.before_agent_start({ systemPromptOptions: { selectedTools: ['bash'], hiddenTools: [], sections } });
  expect(sections.tool_preferences).toMatch(/jq .*ast-grep.*rg /);
  expect(sections.tool_preferences).not.toContain('built-in');
  const input = { command: 'grep x' };
  expect(events.tool_call({ toolName: 'grep', input })).toBeUndefined();
  expect(events.tool_call({ toolName: 'bash', input })).toEqual({ block: true, reason: 'Shell grep is blocked. Use rg in bash.' });
  expect(events.tool_call({ toolName: 'bash', input: { command: 'rg x' } })).toBeUndefined();
});
