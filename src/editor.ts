import { CustomEditor, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { EditorComponent, TUI } from '@earendil-works/pi-tui';

type EditorFactory = NonNullable<ReturnType<ExtensionContext['ui']['getEditorComponent']>>;

// Pi runs shutdown handlers in registration order, so an inner wrapper may retire first.
const retired = new WeakMap<EditorFactory, EditorFactory | undefined>();

export function wrapEditor(ctx: ExtensionContext, decorate: (editor: EditorComponent, tui: TUI) => void) {
  const previous = ctx.ui.getEditorComponent();
  const factory: EditorFactory = (tui, theme, keys) => {
    const editor = previous?.(tui, theme, keys) ?? new CustomEditor(tui, theme, keys, { embedWorkingStatus: true });
    decorate(editor, tui);
    return editor;
  };
  ctx.ui.setEditorComponent(factory);
  return (current: ExtensionContext) => {
    retired.set(factory, previous);
    if (!current.hasUI || current.mode !== 'tui' || current.ui.getEditorComponent() !== factory) return;
    let restore = previous;
    while (restore && retired.has(restore)) restore = retired.get(restore);
    current.ui.setEditorComponent(restore);
  };
}
