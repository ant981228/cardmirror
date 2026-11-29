/**
 * Document host — utilityProcess entry.
 *
 * Holds the documents that are shown in more than one window (single-
 * pane New Window). All the logic is `DocHostService`
 * (src/editor/doc-host-service.ts); this file only connects it to
 * message ports. Main forks this process and hands it one port per
 * window (`{ type: 'port', view }`); a window's requests arrive on its
 * port and replies go back the same way. A port closing means the
 * window is gone.
 *
 * Bundled with esbuild (scripts/build-file-index-service.cjs) because
 * it imports the editor's schema and document plugins from src/.
 */

import { schema } from '../../../src/schema/index.js';
import { DocHostService, type ServiceRequest } from '../../../src/editor/doc-host-service.js';

/** The slice of Electron's MessagePortMain / parentPort surface used
 *  here (no Electron types in a utility-process bundle). */
interface PortLike {
  on(event: 'message', handler: (e: { data: unknown; ports: PortLike[] }) => void): void;
  on(event: 'close', handler: () => void): void;
  postMessage(message: unknown): void;
  start?(): void;
}

const ports = new Map<string, PortLike>();

const service = new DocHostService(schema, (view, reply) => {
  try {
    ports.get(view)?.postMessage(reply);
  } catch {
    /* the window went away between the edit and the answer */
  }
});

function wirePort(view: string, port: PortLike): void {
  ports.set(view, port);
  port.on('message', (e) => {
    try {
      service.handle(view, e.data as ServiceRequest);
    } catch (err) {
      // One bad message must not take every shared document down.
      console.error('[doc-host] request failed:', err);
    }
  });
  port.on('close', () => {
    ports.delete(view);
    service.viewGone(view);
  });
  port.start?.();
}

const parentPort = (process as unknown as { parentPort: PortLike }).parentPort;
parentPort.on('message', (e) => {
  const msg = e.data as { type?: string; view?: string } | null;
  if (msg?.type === 'port' && typeof msg.view === 'string' && e.ports[0]) wirePort(msg.view, e.ports[0]);
});
