/**
 * Taking an editor out of text entry while an armed mode has turned
 * typing off, on macOS.
 *
 * macOS offers accented letters when a letter key is held over an
 * editable field, and it decides that before the page sees the key, so
 * swallowing the key event does not stop it. A mode whose keys are
 * letters (hover select on the home row, with its held precision key;
 * hat mode) would raise that menu over the text. The menu is offered
 * only where text can be entered, so for as long as such a mode has
 * typing off the editor's element is marked not editable. The view is
 * not told: it stays editable to commands, and the element keeps focus
 * through a tabindex, so keys still reach it.
 *
 * Two things go with it and are accepted: the caret is not drawn, and
 * the arrow keys do not move it. Both come back when typing does.
 * Other platforms have no such menu and are left alone.
 */
import type { EditorView } from 'prosemirror-view';

const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '');

const off = new WeakMap<HTMLElement, { tabindex: string | null }>();

/** Turn text entry off (`false`) or back on for a view's element. Safe
 *  to call repeatedly: a view that was redrawn gets the attribute
 *  again. */
export function setTextEntry(view: EditorView, on: boolean): void {
  if (!IS_MAC) return;
  const dom = view.dom as HTMLElement;
  const held = off.get(dom);
  if (!on) {
    if (!held) {
      off.set(dom, { tabindex: dom.getAttribute('tabindex') });
      if (!dom.hasAttribute('tabindex')) dom.setAttribute('tabindex', '-1');
    }
    if (dom.getAttribute('contenteditable') !== 'false') {
      const focused = document.activeElement === dom;
      dom.setAttribute('contenteditable', 'false');
      if (focused && document.activeElement !== dom) dom.focus({ preventScroll: true });
    }
    return;
  }
  if (!held) return;
  off.delete(dom);
  const focused = document.activeElement === dom;
  dom.setAttribute('contenteditable', String(view.editable));
  if (held.tabindex === null) dom.removeAttribute('tabindex');
  else dom.setAttribute('tabindex', held.tabindex);
  if (focused && document.activeElement !== dom) dom.focus({ preventScroll: true });
}
