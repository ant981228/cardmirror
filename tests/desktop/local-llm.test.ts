/**
 * Main-process local-model transport: one bounded JSON POST to an
 * http(s) chat-completions URL, with the raw status + body handed back
 * and every failure reported as a value (never a rejected IPC call).
 */
import { describe, it, expect, vi } from 'vitest';
import { localLlmChat } from '../../apps/desktop/src/local-llm.js';

const URL_OK = 'http://localhost:1234/v1/chat/completions';

describe('localLlmChat', () => {
  it('POSTs the body as JSON with no auth header and returns status + body', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response('{"ok":1}', { status: 200, headers: { 'retry-after': '3' } })),
    );
    const r = await localLlmChat({ url: URL_OK, body: '{"a":1}', timeoutMs: 5000 }, fetchImpl as never);
    expect(r).toEqual({ ok: true, status: 200, body: '{"ok":1}', retryAfter: '3' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(URL_OK);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    expect(init.body).toBe('{"a":1}');
  });

  it('passes an error status through for the renderer to interpret', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('{"error":"x"}', { status: 404 })));
    const r = await localLlmChat({ url: URL_OK, body: '{}' }, fetchImpl as never);
    expect(r).toMatchObject({ ok: true, status: 404, body: '{"error":"x"}' });
  });

  it('refuses malformed payloads, non-http schemes and other paths without fetching', async () => {
    const fetchImpl = vi.fn();
    for (const payload of [
      null,
      { url: URL_OK },
      { url: 'not a url', body: '{}' },
      { url: 'file:///etc/passwd/chat/completions', body: '{}' },
      { url: 'http://localhost:1234/v1/models', body: '{}' },
      { url: URL_OK, body: 'x'.repeat(9 * 1024 * 1024) },
    ]) {
      const r = await localLlmChat(payload, fetchImpl as never);
      expect(r).toMatchObject({ ok: false, error: 'bad-request' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports a refused connection as a network failure with the cause code', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })),
    );
    const r = await localLlmChat({ url: URL_OK, body: '{}' }, fetchImpl as never);
    expect(r).toEqual({ ok: false, error: 'network', message: 'ECONNREFUSED' });
  });

  it('times out a server that never answers', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    vi.useFakeTimers();
    try {
      const pending = localLlmChat({ url: URL_OK, body: '{}', timeoutMs: 1000 }, fetchImpl as never);
      await vi.advanceTimersByTimeAsync(1001);
      expect(await pending).toEqual({ ok: false, error: 'timeout', message: '' });
    } finally {
      vi.useRealTimers();
    }
  });
});
