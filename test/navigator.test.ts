import { test, expect } from 'bun:test';
import { Container, Text } from '@earendil-works/pi-tui';
import { rowOf } from '../src/navigator.ts';

test('rowOf counts the rows drawn before a component in nested containers', () => {
  const target = new Text('target', 0, 0);
  const chat = new Container();
  chat.addChild(new Text('a\nb', 0, 0));
  chat.addChild(target);
  const document = new Container();
  document.addChild(new Text('header', 0, 0));
  document.addChild(chat);
  expect(rowOf(document, target, 40)).toBe(3);
  expect(rowOf(document, new Text('other', 0, 0), 40)).toBeUndefined();
});
