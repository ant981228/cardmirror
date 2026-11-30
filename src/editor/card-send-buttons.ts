/**
 * "Send to speech" and "Send to dropzone" for a whole stored card — the
 * two buttons in the Inbox's and Manage Quick Cards' toolbars.
 *
 * Each is live only when its destination exists:
 *   - Send to speech: while a speech document is designated;
 *   - Send to dropzone: while the shelf is switched on in Settings.
 * Otherwise the button is greyed and its tooltip says what is missing.
 * Both follow changes while the window is open (a speech document
 * pinned in another window, the shelf turned on).
 *
 * The buttons take the card from `getSlice` at click time, so an
 * editable host (the quick card editor) sends what is on screen.
 */

import type { Slice } from 'prosemirror-model';
import { setIcon } from './icons';
import { settings } from './settings.js';
import { showToast } from './toast.js';
import { getSpeechDocResolver } from './speech-doc-registry.js';
import { hasSpeechDoc, sendSliceToSpeech } from './speech-doc-send.js';
import { dropzoneEnabled, sendSliceToDropzone } from './dropzone-send.js';

export interface CardSendButtons {
  speech: HTMLButtonElement;
  dropzone: HTMLButtonElement;
  /** Re-read whether each destination exists. */
  refresh(): void;
  /** Stop following settings and the speech designation. */
  dispose(): void;
}

function toolButton(cls: string, iconName: Parameters<typeof setIcon>[1], label: string): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `pmd-inbox-tool ${cls}`;
  const icon = document.createElement('span');
  icon.className = 'pmd-inbox-tool-icon';
  setIcon(icon, iconName);
  const text = document.createElement('span');
  text.textContent = label;
  el.append(icon, text);
  return el;
}

export function buildCardSendButtons(getSlice: () => Slice | null): CardSendButtons {
  const speech = toolButton('pmd-card-send-speech', 'send-cursor', 'Send to speech');
  const dropzone = toolButton('pmd-card-send-dropzone', 'shelf', 'Send to dropzone');

  const refresh = (): void => {
    const speechOn = hasSpeechDoc();
    speech.disabled = !speechOn;
    speech.title = speechOn
      ? 'Insert this card into the speech document, at its cursor'
      : 'No speech document: create one, or pin a document as the speech doc, to send there';
    const shelfOn = dropzoneEnabled();
    dropzone.disabled = !shelfOn;
    dropzone.title = shelfOn
      ? 'Put this card on the dropzone shelf'
      : 'The dropzone shelf is off: turn it on in Settings to send there';
  };

  speech.addEventListener('click', () => {
    const slice = getSlice();
    if (!slice || speech.disabled) return;
    if (sendSliceToSpeech(slice, false)) showToast('Sent to the speech document');
    else refresh(); // the designation went away under the button
  });
  dropzone.addEventListener('click', () => {
    const slice = getSlice();
    if (!slice || dropzone.disabled) return;
    void sendSliceToDropzone(slice).then((n) => {
      showToast(n === 1 ? 'Added to the dropzone shelf' : `Added ${n} items to the dropzone shelf`);
    });
  });

  const unsubSettings = settings.subscribe(() => refresh());
  const unsubSpeech = getSpeechDocResolver().subscribe(() => refresh());
  refresh();
  return {
    speech,
    dropzone,
    refresh,
    dispose: () => {
      unsubSettings();
      unsubSpeech();
    },
  };
}
