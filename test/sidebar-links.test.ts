import { expect, test } from 'bun:test';
import { fileLinkTargets } from '../src/sidebar/links.ts';

test('a preview resolves local links before project links while chat uses only the project', () => {
  const cwd = '/repo';
  const from = '/repo/docs/index.md';
  const href = 'guide.md#L7';
  const project = { path: '/repo/guide.md', line: 7 };
  expect(fileLinkTargets({ href, cwd, from })).toEqual([{ path: '/repo/docs/guide.md', line: 7 }, project]);
  expect(fileLinkTargets({ href, cwd })).toEqual([project]);
  expect(fileLinkTargets({ href, cwd, from: '/repo/index.md' })).toEqual([project]);
  expect(fileLinkTargets({ href: 'file:///repo/guide.md#L7', cwd, from })).toEqual([project]);
  expect(fileLinkTargets({ href: 'https://example.org', cwd, from })).toEqual([]);
});
