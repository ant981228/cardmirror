/**
 * Mirror an element's `hidden` attribute onto a class on `<body>`.
 *
 * A stylesheet rule like `body:has(#x:not([hidden])) .y` makes Chromium
 * re-style the whole body subtree whenever ANY element's `hidden`
 * attribute changes: the `:has()` argument mentions `[hidden]`, and body
 * is an ancestor of everything. With a large document open, every menu,
 * popover or status chip that shows or hides paid a style recalc of the
 * entire editor DOM (about 30 ms on a 3000-card file). A body class gives
 * the same styling, and its invalidation fires only when the watched
 * element really changes.
 *
 * The MutationObserver callback runs at the microtask checkpoint, so the
 * class is in place before the next frame renders.
 */
export function mirrorHiddenToBodyClass(el: HTMLElement, bodyClass: string): () => void {
  const sync = (): void => {
    const shown = !el.hidden;
    if (document.body.classList.contains(bodyClass) !== shown) {
      document.body.classList.toggle(bodyClass, shown);
    }
  };
  sync();
  const mo = new MutationObserver(sync);
  mo.observe(el, { attributes: true, attributeFilter: ['hidden'] });
  return () => mo.disconnect();
}
