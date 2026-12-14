/**
 * Status-bar pills for updates to downloaded models, shown beside the
 * app's own update chip (src/editor/model-update-chip.ts renders them).
 *
 * A model is a separate download pinned by each build. After an app
 * update that pins a newer one, the model already on disk keeps
 * working and its owner posts a pill here offering the new one. Main
 * holds the list so a window opened later shows the same pills.
 */
import { BrowserWindow, ipcMain } from 'electron';

export type ModelUpdateChipState = { state: 'available'; sizeMB: number } | { state: 'downloading'; percent: number };
export type ModelUpdateChip = { id: string; label: string } & ModelUpdateChipState;

const chips = new Map<string, ModelUpdateChip>();
const actions = new Map<string, () => void>();

function list(): ModelUpdateChip[] {
  return [...chips.values()];
}

function same(a: ModelUpdateChip | undefined, b: ModelUpdateChip | null): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b);
}

/** Show, change or (null) remove one model's pill. `label` is the
 *  model's name in the middle of a sentence ("cite model"). */
export function setModelUpdateChip(id: string, label: string, state: ModelUpdateChipState | null): void {
  const next: ModelUpdateChip | null = state ? { id, label, ...state } : null;
  if (same(chips.get(id), next)) return;
  if (next) chips.set(id, next);
  else chips.delete(id);
  const payload = list();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('model-update:chips', payload);
  }
}

/** What a click on a model's pill does while it says "available". */
export function onModelUpdateChipAction(id: string, action: () => void): void {
  actions.set(id, action);
}

export function registerModelUpdateChipIpc(): void {
  ipcMain.handle('host:model-update-chips', async () => list());
  ipcMain.handle('host:model-update-chip-action', async (_event, id: unknown) => {
    if (typeof id !== 'string' || chips.get(id)?.state !== 'available') return;
    actions.get(id)?.();
  });
}
