import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';

const languages = new Map<string, { icon: string; name: string }>();
for (const [icon, name, ...aliases] of [
  ['', 'Python', 'py', 'py3', 'python3'],
  ['', 'JavaScript', 'js', 'mjs', 'cjs'],
  ['', 'TypeScript', 'ts', 'mts', 'cts'],
  ['', 'JSX'], ['', 'TSX'], ['', 'Node.js', 'node', 'nodejs'],
  ['', 'Bash'], ['', 'Shell', 'sh'], ['', 'Zsh'], ['', 'Fish'], ['', 'Ksh'],
  ['', 'Terminal', 'console', 'shell-session', 'shellsession'], ['', 'PowerShell', 'ps1', 'pwsh'],
  ['', 'Rust', 'rs'], ['', 'Go', 'golang'], ['', 'Java'], ['', 'Kotlin', 'kt', 'kts'],
  ['', 'C'], ['', 'C++', 'cpp', 'cxx', 'cc'], ['', 'C#', 'csharp', 'cs'], ['', 'F#', 'fsharp', 'fs'],
  ['', 'Ruby', 'rb'], ['', 'PHP'], ['', 'Lua'], ['', 'Swift'], ['', 'Dart'],
  ['', 'Elixir', 'ex', 'exs'], ['', 'Haskell', 'hs'], ['', 'R'], ['', 'Zig'], ['', 'Scala'],
  ['', 'HTML', 'html5'], ['', 'CSS'], ['', 'SCSS'], ['', 'Sass'], ['', 'XML'], ['', 'SVG'],
  ['', 'Vue'], ['', 'Svelte'], ['', 'JSON'], ['', 'JSONC'], ['', 'JSON5'],
  ['', 'YAML', 'yml'], ['', 'TOML'], ['', 'INI'], ['', 'CSV'],
  ['', 'SQL'], ['', 'PostgreSQL', 'postgres', 'pgsql'], ['', 'MySQL'], ['', 'GraphQL', 'gql'],
  ['', 'Markdown', 'md', 'mdown'], ['', 'LaTeX', 'tex'], ['󰊄', 'Typst', 'typ'],
  ['', 'Dockerfile', 'docker'], ['', 'Makefile', 'make'], ['', 'Diff', 'patch'],
  ['', 'Plain text', 'txt', 'plaintext', 'text'], ['', 'Protocol Buffers', 'proto', 'protobuf'],
]) {
  for (const key of [name.toLowerCase(), ...aliases]) languages.set(key, { icon, name });
}

export function codeLabel(label: string, width: number) {
  if (!label || width < 1) return '';
  const language = languages.get(label.toLowerCase());
  const name = language?.name ?? label;
  if (language && process.env.PI_QOL_CODE_ICONS !== '0') {
    const decorated = language.icon + ' ' + name;
    if (visibleWidth(decorated) <= width) return decorated;
  }
  if (visibleWidth(name) <= width) return name;
  return truncateToWidth(label, width);
}
