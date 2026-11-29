/**
 * This window's line to the document host (the background process that
 * holds documents shown in more than one window — doc-host-service.ts).
 *
 *   window ──(host.requestDocHostPort)──▶ main ──▶ service
 *   window ◀──(cardmirror:doc-host-port, {view})── preload ◀── main
 *
 * One port per call to `openDocHostLine`: a port is one VIEW, named by
 * main. Messages are plain JSON both ways.
 */

import { getElectronHost } from './host/index.js';
import type { ServiceReply, ServiceRequest } from './doc-host-service.js';

export interface DocHostLine {
  /** This view's name at the service. */
  readonly view: string;
  send(req: ServiceRequest): void;
  /** Replies, in order. One listener. */
  onReply(handler: (reply: ServiceReply) => void): void;
  close(): void;
}

const PORT_TIMEOUT_MS = 5000;

/** Test seam: supply lines without Electron. */
let lineFactory: (() => Promise<DocHostLine | null>) | null = null;
export function setDocHostLineFactoryForTests(factory: (() => Promise<DocHostLine | null>) | null): void {
  lineFactory = factory;
}

/** Whether this build can show a document in several windows. */
export function docHostAvailable(): boolean {
  if (lineFactory) return true;
  const host = getElectronHost();
  return !!host && typeof (window as unknown as { electronAPI?: { requestDocHostPort?: unknown } }).electronAPI?.requestDocHostPort === 'function';
}

// Port requests are answered in order, so a queue pairs each request
// with its port.
let waiting: Array<(got: { port: MessagePort; view: string }) => void> = [];
let listening = false;

export async function openDocHostLine(): Promise<DocHostLine | null> {
  if (lineFactory) return lineFactory();
  const host = getElectronHost();
  if (!host) return null;
  if (!listening) {
    listening = true;
    window.addEventListener('message', (e: MessageEvent) => {
      const data = e.data as { type?: string; view?: string } | null;
      if (data?.type !== 'cardmirror:doc-host-port' || typeof data.view !== 'string' || !e.ports[0]) return;
      waiting.shift()?.({ port: e.ports[0], view: data.view });
    });
  }
  const got = new Promise<{ port: MessagePort; view: string } | null>((resolve) => {
    const settle = (v: { port: MessagePort; view: string }): void => {
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => {
      waiting = waiting.filter((w) => w !== settle);
      resolve(null);
    }, PORT_TIMEOUT_MS);
    waiting.push(settle);
  });
  if (!host.requestDocHostPort()) return null;
  const line = await got;
  if (!line) return null;
  const { port, view } = line;
  let handler: ((reply: ServiceReply) => void) | null = null;
  const early: ServiceReply[] = [];
  port.onmessage = (e: MessageEvent) => {
    const reply = e.data as ServiceReply;
    if (handler) handler(reply);
    else early.push(reply);
  };
  return {
    view,
    send: (req) => port.postMessage(req),
    onReply(h) {
      handler = h;
      for (const r of early.splice(0)) h(r);
    },
    close: () => port.close(),
  };
}
