import type { Theme } from '@earendil-works/pi-coding-agent';
import type { ScrollBody } from './scroll-body.ts';

/** What the sidebar needs from each tab. The sidebar draws the tab bar, border, and footer around the body. */
export interface SidebarTab {
  readonly key: string;
  title(): string;
  /** Exactly `height` rows of at most `width` columns. */
  render(width: number, height: number, theme: Theme): string[];
  /** Returns false to let the sidebar handle the key. */
  handleInput(data: string): boolean;
  hints(): string;
  /** The scroll area that wheel and drag-selection act on, if any. */
  readonly body?: ScrollBody;
  /** Rows at the top of the body that are not part of `body` (such as a search box). */
  bodyTop?(): number;
  /** A click in the body that is not a selection. Rows and columns are relative to the body. */
  click?(x: number, y: number): void;
  /** Everything Ctrl+A copies. */
  copyAll?(): string;
  setFocused?(focused: boolean): void;
  refresh?(): void;
  dispose?(): void;
}
