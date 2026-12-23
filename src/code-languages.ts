import { nativeSizingEnabled, wideIcon } from './heading-size.ts';
import { truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';

const languages = new Map<string, { icon: string; name: string; dark: number; light: number }>();
const accents = new Map<string, [number, number]>([
  ['JS', [220, 94]], ['TS', [75, 25]], ['', [221, 94]], ['', [81, 24]], ['', [113, 28]],
  ['', [215, 130]], ['', [80, 30]], ['', [209, 124]], ['', [183, 91]], ['', [183, 91]],
  ['', [203, 124]], ['', [147, 61]], ['', [209, 124]], ['', [183, 91]], ['', [215, 130]],
  ['', [209, 124]], ['', [75, 25]], ['', [212, 125]], ['', [78, 29]], ['', [209, 124]],
  ['', [221, 94]], ['', [210, 124]], ['', [212, 125]], ['', [209, 124]], ['', [75, 25]],
  ['', [75, 25]], ['', [111, 25]], ['', [75, 25]], ['', [81, 24]], ['', [111, 25]],
  ['', [81, 24]], ['', [183, 91]], ['', [75, 25]], ['', [203, 124]], ['', [215, 130]],
  ['', [221, 94]], ['', [152, 24]], ['', [110, 25]], ['', [80, 30]], ['', [117, 25]],
  ['', [80, 30]], ['󰊄', [81, 24]], ['', [212, 125]], ['', [152, 24]],
  ['', [114, 28]], ['', [114, 28]], ['', [114, 28]], ['', [81, 24]], ['', [114, 28]],
]);
for (const [icon, name, ...aliases] of [
  ['', 'Python', 'py', 'py3', 'python3'],
  ['JS', 'JavaScript', 'js', 'mjs', 'cjs'],
  ['TS', 'TypeScript', 'ts', 'mts', 'cts'],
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
  const [dark, light] = accents.get(icon) ?? [111, 25];
  const language = { icon, name, dark, light };
  for (const key of [name.toLowerCase(), ...aliases]) languages.set(key, language);
}

export function codeLabel(label: string, width: number, light = false) {
  if (!label || width < 1) return '';
  const language = languages.get(label.toLowerCase());
  if (!language) return truncateToWidth(label, width);
  const { name, icon, dark } = language;
  const accent = light ? language.light : dark;
  const title = name.length <= width ? name : truncateToWidth(label, width);
  const ink = `\x1b[38;5;${accent}m`;
  let prefix = ink;
  const showIcon = process.env.PI_QOL_CODE_ICONS !== '0';
  if (showIcon && nativeSizingEnabled() && name.length + 3 <= width) {
    const logo = icon === 'JS' ? '' : icon === 'TS' ? '' : icon;
    prefix = ink + wideIcon(logo) + ' ';
  } else if (showIcon && visibleWidth(icon) + 1 + name.length <= width) {
    prefix = icon === 'JS' || icon === 'TS'
      ? `\x1b[48;5;${dark};38;5;16m${icon}\x1b[49m${ink} `
      : ink + icon + ' ';
  }
  return `\x1b[22;1m${prefix}${title}\x1b[39;22m`;
}
