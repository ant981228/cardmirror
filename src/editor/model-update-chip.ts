/**
 * Status-bar pills for updates to downloaded models, beside the app's
 * own update chip and styled like it. A model is a separate download
 * pinned by each build: after an app update that pins a newer one, the
 * model already on disk keeps working and a pill offers the new one.
 * Two states per model:
 *
 *   'available'   — click = download it.
 *   'downloading' — shows the percent. Click = nothing.
 *
 * A pill goes away when its download is in place; the model's next use
 * runs on the new files, with no restart. Someone who never downloaded
 * a model sees no pill for it: a first download starts from Settings.
 */

export type ModelUpdateChip = { id: string; label: string } & (
  | { state: 'available'; sizeMB: number }
  | { state: 'downloading'; percent: number }
);

export interface ModelUpdateChipHost {
  modelUpdateChips(): Promise<ModelUpdateChip[]>;
  modelUpdateChipAction(id: string): Promise<void>;
  onModelUpdateChips(handler: (chips: ModelUpdateChip[]) => void): () => void;
}

function capitalized(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Render one model's state into its button. Exported for tests. */
export function renderModelUpdateChip(el: HTMLButtonElement, chip: ModelUpdateChip): void {
  if (chip.state === 'downloading') {
    el.textContent = `Downloading ${chip.label} update… ${chip.percent}%`;
    el.title = `The ${chip.label} keeps working while its update downloads`;
  } else {
    el.textContent = `${capitalized(chip.label)} update available`;
    el.title = `Download the ${chip.label} update (about ${chip.sizeMB} MB). The ${chip.label} keeps working meanwhile.`;
  }
}

/** Keep one pill per model right after `anchor`, with its look. */
export function initModelUpdateChips(anchor: HTMLElement, host: ModelUpdateChipHost): () => void {
  const buttons = new Map<string, HTMLButtonElement>();
  const render = (chips: ModelUpdateChip[]): void => {
    const live = new Set(chips.map((c) => c.id));
    for (const [id, el] of buttons) {
      if (live.has(id)) continue;
      el.remove();
      buttons.delete(id);
    }
    let after: HTMLElement = anchor;
    for (const chip of chips) {
      let el = buttons.get(chip.id);
      if (!el) {
        el = document.createElement('button');
        el.type = 'button';
        el.className = `${anchor.className} pmd-model-chip`.trim();
        el.addEventListener('click', () => {
          void host.modelUpdateChipAction(chip.id).catch((err) => {
            console.warn('Model update chip action failed:', err);
          });
        });
        buttons.set(chip.id, el);
      }
      if (after.nextElementSibling !== el) after.insertAdjacentElement('afterend', el);
      renderModelUpdateChip(el, chip);
      after = el;
    }
  };
  const unsubscribe = host.onModelUpdateChips(render);
  void host
    .modelUpdateChips()
    .then(render)
    .catch(() => {});
  return unsubscribe;
}

function chipHost(): ModelUpdateChipHost | null {
  const api = (window as unknown as { electronAPI?: Partial<ModelUpdateChipHost> }).electronAPI;
  if (!api?.modelUpdateChips || !api.modelUpdateChipAction || !api.onModelUpdateChips) return null;
  return api as ModelUpdateChipHost;
}

/** Put the model pills after one of the app's update chips (the
 *  status-bar one or the home screen's copy). */
export function mountModelUpdateChipsAfter(updateChip: HTMLElement): void {
  const host = chipHost();
  if (host) initModelUpdateChips(updateChip, host);
}
