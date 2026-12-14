/**
 * "Use a local model for cites": cite-routed calls go to the
 * downloadable local model through the desktop main process (no key, no
 * cloud host) while every other call keeps using the selected provider.
 * Covers the routing, the gate, the request shape, reasoning-block
 * stripping, and the failure messages.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  callLlm,
  aiGateToast,
  usesLocalModel,
  stripThinkBlock,
  unloadLocalCiteModel,
  NO_THINK_PREFILL,
  LlmError,
} from '../../src/editor/ai/llm.js';
import { settings, SETTING_METADATA } from '../../src/editor/settings.js';
import { requestCite } from '../../src/editor/ai/cite-creator.js';
import * as hostIndex from '../../src/editor/host/index.js';

const MESSAGES = [{ role: 'user' as const, content: 'Smith 2024' }];
const OK_CHAT = { choices: [{ message: { content: 'formatted' }, finish_reason: 'stop' }] };
const OK_ANTHROPIC = { content: [{ type: 'text', text: 'cloud' }], stop_reason: 'end_turn' };

function stubFetch(body: unknown, status = 200) {
  const mock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** A desktop host that has the local cite model channel. */
function stubHost(result: unknown) {
  const citeModelChat = vi.fn(() => Promise.resolve(result));
  vi.spyOn(hostIndex, 'getElectronHost').mockReturnValue({
    citeModelAvailable: () => true,
    citeModelChat,
  } as never);
  return citeModelChat;
}
const ok = (body: unknown, status = 200) => ({ ok: true, status, body: JSON.stringify(body), retryAfter: null });

function localOn(): void {
  settings.set('aiFeaturesEnabled', true);
  settings.set('aiLocalCites', true);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  settings.set('aiFeaturesEnabled', false);
  settings.set('aiLocalCites', false);
  settings.set('anthropicApiKey', '');
  settings.set('aiProvider', 'anthropic');
});

describe('local model for cites — routing', () => {
  it('sends a cite call to the local model through main, with no key and no fetch', async () => {
    localOn();
    const fetchMock = stubFetch(OK_CHAT);
    const ipc = stubHost(ok(OK_CHAT));
    const reply = await callLlm({ apiKey: '', route: 'cite', system: 'sys', messages: MESSAGES });
    expect(reply.text).toBe('formatted');
    expect(fetchMock).not.toHaveBeenCalled();
    const sent = (ipc.mock.calls[0] as unknown as [{ body: string; timeoutMs: number }])[0];
    expect(sent).not.toHaveProperty('url');
    const body = JSON.parse(sent.body);
    expect(body).not.toHaveProperty('model');
    expect(body.temperature).toBe(0);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'sys' });
    // The reply is started past the model's reasoning block.
    expect(body.messages.at(-1)).toEqual({ role: 'assistant', content: NO_THINK_PREFILL });
  });

  it('keeps a non-cite call on the selected provider even with the setting on', async () => {
    localOn();
    settings.set('anthropicApiKey', 'sk-test');
    const ipc = stubHost(ok(OK_CHAT));
    const mock = stubFetch(OK_ANTHROPIC);
    const reply = await callLlm({ apiKey: 'sk-test', messages: MESSAGES });
    expect(reply.text).toBe('cloud');
    expect(ipc).not.toHaveBeenCalled();
    expect(String((mock.mock.calls[0] as unknown as [string])[0])).toContain('anthropic');
  });

  it('keeps a cite call on the selected provider when the setting is off', async () => {
    settings.set('aiFeaturesEnabled', true);
    const ipc = stubHost(ok(OK_CHAT));
    stubFetch(OK_ANTHROPIC);
    const reply = await callLlm({ apiKey: 'sk-test', route: 'cite', messages: MESSAGES });
    expect(reply.text).toBe('cloud');
    expect(ipc).not.toHaveBeenCalled();
  });

  it('keeps a cite call on the selected provider where the model does not exist (web, old shell)', async () => {
    localOn();
    stubFetch(OK_ANTHROPIC);
    expect(usesLocalModel('cite')).toBe(false);
    vi.spyOn(hostIndex, 'getElectronHost').mockReturnValue({ citeModelAvailable: () => false } as never);
    expect(usesLocalModel('cite')).toBe(false);
    const reply = await callLlm({ apiKey: 'sk-test', route: 'cite', messages: MESSAGES });
    expect(reply.text).toBe('cloud');
  });

  it('a non-cite call with no key still fails as no-key with the setting on', async () => {
    localOn();
    stubHost(ok(OK_CHAT));
    const err = (await callLlm({ apiKey: '', messages: MESSAGES }).catch((e) => e)) as LlmError;
    expect(err.kind).toBe('no-key');
  });
});

describe('local model for cites — gate', () => {
  it('lets the cite route through with no API key, and only the cite route', () => {
    localOn();
    stubHost(ok(OK_CHAT));
    expect(usesLocalModel('cite')).toBe(true);
    expect(usesLocalModel(undefined)).toBe(false);
    expect(aiGateToast('cite')).toBe(true);
    expect(aiGateToast()).toBe(false);
  });

  it('still requires the AI master switch', () => {
    settings.set('aiLocalCites', true);
    stubHost(ok(OK_CHAT));
    expect(aiGateToast('cite')).toBe(false);
  });

  it('the settings rows are desktop-only and the download row hangs off the toggle', () => {
    const toggle = SETTING_METADATA.find((m) => m.key === 'aiLocalCites')!;
    const model = SETTING_METADATA.find((m) => m.key === 'aiLocalCiteModel')!;
    expect(toggle.electronOnly).toBe(true);
    expect(toggle.dependsOn).toBe('aiFeaturesEnabled');
    expect(model.electronOnly).toBe(true);
    expect(model.kind).toBe('citeModel');
    expect(model.dependsOn).toEqual(['aiFeaturesEnabled', 'aiLocalCites']);
    expect(toggle.mobile ?? false).toBe(false);
  });
});

describe('unload command', () => {
  it('stops the model through main and reports either outcome', async () => {
    const toast = await import('../../src/editor/toast.js');
    const shown = vi.spyOn(toast, 'showToast').mockImplementation(() => undefined as never);
    const citeModelUnload = vi.fn(() => Promise.resolve(true));
    vi.spyOn(hostIndex, 'getElectronHost').mockReturnValue({ citeModelAvailable: () => true, citeModelUnload } as never);
    await unloadLocalCiteModel();
    expect(citeModelUnload).toHaveBeenCalledTimes(1);
    expect(String(shown.mock.calls.at(-1)![0])).toMatch(/unloaded/);
    citeModelUnload.mockResolvedValueOnce(false);
    await unloadLocalCiteModel();
    expect(String(shown.mock.calls.at(-1)![0])).toMatch(/isn't loaded/);
  });

  it('says desktop-only where there is no model', async () => {
    const toast = await import('../../src/editor/toast.js');
    const shown = vi.spyOn(toast, 'showToast').mockImplementation(() => undefined as never);
    await unloadLocalCiteModel();
    expect(String(shown.mock.calls.at(-1)![0])).toMatch(/desktop app/);
  });
});

describe('local model for cites — replies and failures', () => {
  const call = () => callLlm({ apiKey: '', route: 'cite', messages: MESSAGES }).catch((e) => e) as Promise<LlmError>;

  it('strips a leading reasoning block and nothing else', async () => {
    expect(stripThinkBlock('<think>\n\n</think>\n\nSmith 24, x')).toBe('Smith 24, x');
    expect(stripThinkBlock('Smith 24, <think> is a word')).toBe('Smith 24, <think> is a word');
    localOn();
    stubHost(ok({ choices: [{ message: { content: '<think>\n\n</think>\n\nSmith 24, x' }, finish_reason: 'stop' }] }));
    const reply = await callLlm({ apiKey: '', route: 'cite', messages: MESSAGES });
    expect(reply.text).toBe('Smith 24, x');
  });

  it('reports a reasoning-only reply instead of returning empty text', async () => {
    localOn();
    stubHost(ok({ choices: [{ message: { content: '<think>hmm</think>' }, finish_reason: 'stop' }] }));
    const err = await call();
    expect(err).toBeInstanceOf(LlmError);
    expect(err.kind).toBe('parse');
  });

  it('points at the download when the model is not installed', async () => {
    localOn();
    stubHost({ ok: false, error: 'not-installed', message: '' });
    const err = await call();
    expect(err.kind).toBe('model');
    expect(err.message).toMatch(/isn't downloaded yet.*Local cite model/);
  });

  it('passes on why the model could not start', async () => {
    localOn();
    stubHost({ ok: false, error: 'start-failed', message: 'The model took too long to load.' });
    const err = await call();
    expect(err.kind).toBe('server');
    expect(err.message).toMatch(/couldn't start.*took too long/);
  });

  it('turns a dropped connection and a timeout into readable network errors', async () => {
    localOn();
    stubHost({ ok: false, error: 'network', message: 'ECONNRESET' });
    let err = await call();
    expect(err.kind).toBe('network');
    expect(err.message).toMatch(/stopped answering.*ECONNRESET/);
    stubHost({ ok: false, error: 'timeout', message: '' });
    err = await call();
    expect(err.message).toMatch(/too long to answer/);
  });

  it('surfaces an error status with the server detail', async () => {
    localOn();
    stubHost(ok({ error: { message: 'context exceeded' } }, 400));
    const err = await call();
    expect(err.kind).toBe('server');
    expect(err.message).toMatch(/400: context exceeded/);
  });

  it('says so when the reply is not JSON', async () => {
    localOn();
    stubHost({ ok: true, status: 200, body: '<html>', retryAfter: null });
    const err = await call();
    expect(err.kind).toBe('parse');
  });

  it('requestCite cleans PDF soft hyphens, uses compact LOCAL_CITE_PROMPT, and restores verbatim URLs', async () => {
    localOn();
    const url = 'https://www.brookings.edu/articles/test-slug/';
    const replyBlock =
      `[[CITE]]\nGraham Allison 24, Harvard, "Title," Brookings, 02/06/2024, ${url.replace('test-slug', 'test-slgu')}\n` +
      `[[TOKENS]]\nAllison 24\n[[END]]`;
    const ipc = stubHost(ok({ choices: [{ message: { content: `<think>\n\n</think>\n\n${replyBlock}` }, finish_reason: 'stop' }] }));
    const res = await requestCite('', `Gra\u00ADham Allison\n02/06/2024\n${url}`, 'custom cloud prompt ignored');
    const sent = JSON.parse((ipc.mock.calls[0] as unknown as [{ body: string }])[0].body);
    expect(sent.messages[0].content).toContain('[[CITE]]');
    expect(sent.messages[0].content).not.toBe('custom cloud prompt ignored');
    expect(sent.messages[1].content).toBe(`Graham Allison\n02/06/2024\n${url}`);
    expect(res.cite).toContain(url);
    expect(res.tokens).toEqual(['Allison 24']);
  });
});
