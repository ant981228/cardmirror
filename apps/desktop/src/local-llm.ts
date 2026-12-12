/**
 * One chat-completions POST to a model server on this machine, made
 * from the main process (cite-model/ipc.ts builds the URL from the
 * loopback port it started the server on).
 *
 * Deliberately narrow: a single JSON POST to an http(s) chat-completions
 * URL, no caller-supplied headers or method, bounded body and timeout,
 * returning the raw status + body for the renderer's existing parsing.
 * Pure apart from the injected `fetch`, so it tests without Electron.
 */

export type LocalLlmChatResult =
  | { ok: true; status: number; body: string; retryAfter: string | null }
  | { ok: false; error: 'timeout' | 'network' | 'bad-request'; message: string };

/** Request bodies are prompts plus a cite's text — far below this. The
 *  cap just bounds what a confused caller can push through main. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_TIMEOUT_MS = 300_000;

const bad = (message: string): LocalLlmChatResult => ({ ok: false, error: 'bad-request', message });

export async function localLlmChat(
  payload: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<LocalLlmChatResult> {
  const p = (payload ?? {}) as { url?: unknown; body?: unknown; timeoutMs?: unknown };
  if (typeof p.url !== 'string' || typeof p.body !== 'string') return bad('Malformed request.');
  let url: URL;
  try {
    url = new URL(p.url);
  } catch {
    return bad('The server address is not a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return bad('The server address must start with http:// or https://.');
  }
  if (!url.pathname.endsWith('/chat/completions')) return bad('Unexpected request path.');
  if (Buffer.byteLength(p.body, 'utf8') > MAX_BODY_BYTES) return bad('The request is too large.');
  const requested = typeof p.timeoutMs === 'number' && Number.isFinite(p.timeoutMs) ? p.timeoutMs : DEFAULT_TIMEOUT_MS;
  const timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, requested));

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: p.body,
      signal: ctl.signal,
    });
    // Read the body under the same timer — a server that stalls
    // mid-generation must still time out.
    const body = await res.text();
    return { ok: true, status: res.status, body, retryAfter: res.headers.get('retry-after') };
  } catch (e) {
    if (ctl.signal.aborted) return { ok: false, error: 'timeout', message: '' };
    const cause = (e as { cause?: { code?: string; message?: string } } | null)?.cause;
    const message = cause?.code ?? cause?.message ?? (e instanceof Error ? e.message : String(e));
    return { ok: false, error: 'network', message };
  } finally {
    clearTimeout(timer);
  }
}
