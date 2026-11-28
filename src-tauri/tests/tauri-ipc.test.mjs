import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const transport = readFileSync(new URL('../src/app/tauri_ipc.js', import.meta.url), 'utf8');
const channelFetch = 'plugin:__TAURI_CHANNEL__|fetch';

function startTransport({ frame = false, android = false, fetch = globalThis.fetch } = {}) {
  const { promise, resolve } = Promise.withResolvers();
  const internals = {
    convertFileSrc: (command, protocol) => `${protocol}://localhost/${command}`,
    runCallback: (id, data) => resolve({ id, data }),
  };
  const window = {
    __TAURI_INTERNALS__: internals,
    ipc: { postMessage: (data) => resolve(JSON.parse(data)) },
  };
  window.top = frame ? {} : window;
  runInNewContext(transport.replace('__INVOKE_KEY__', '"test-key"').replace('__RAPIDRAW_ANDROID__', String(android)), {
    window,
    Headers,
    fetch,
    ArrayBuffer,
    Uint8Array,
    Map,
  });
  return { send: internals.postMessage, response: promise };
}

test('embedded documents do not install the native transport', () => {
  for (const android of [false, true]) {
    assert.equal(startTransport({ frame: true, android }).send, undefined);
  }
});

test('top-level requests preserve structured payloads and binary responses', { timeout: 2000 }, async () => {
  let body;
  let key;
  const { send, response } = startTransport({
    fetch: async (_url, options) => {
      body = options.body;
      key = options.headers.get('Tauri-Invoke-Key');
      return new Response(Uint8Array.of(2, 3), { headers: { 'Tauri-Response': 'ok' } });
    },
  });
  send({
    cmd: 'preview',
    callback: 3,
    error: 4,
    payload: { map: new Map([['a', 1]]), channel: { __TAURI_TO_IPC_KEY__: () => '__CHANNEL__:5' } },
  });
  const result = await response;
  assert.equal(key, 'test-key');
  assert.deepEqual(JSON.parse(body), { map: { a: 1 }, channel: '__CHANNEL__:5' });
  assert.equal(result.id, 3);
  assert.deepEqual([...new Uint8Array(result.data)], [2, 3]);
});

test('failed protocol requests fall back to native postMessage', { timeout: 2000 }, async () => {
  const { send, response } = startTransport({ fetch: () => Promise.reject(new Error('protocol unavailable')) });
  send({ cmd: 'preview', callback: 3, error: 4, payload: Uint8Array.of(2, 3) });
  const result = await response;
  assert.equal(result.__TAURI_INVOKE_KEY__, 'test-key');
  assert.equal(result.options.customProtocolIpcBlocked, true);
  assert.deepEqual(result.payload, [2, 3]);
});

test(
  'Android sends commands via postMessage and fetches channel data via the protocol',
  { timeout: 2000 },
  async () => {
    const android = startTransport({ android: true });
    android.send({ cmd: 'preview', callback: 3, error: 4, payload: {} });
    assert.equal((await android.response).options.customProtocolIpcBlocked, false);

    const channel = startTransport({
      android: true,
      fetch: async (url) => {
        assert.equal(url, `ipc://localhost/${channelFetch}`);
        return new Response('{"ok":true}', {
          headers: { 'Content-Type': 'application/json, application/json', 'Tauri-Response': 'ok' },
        });
      },
    });
    channel.send({ cmd: channelFetch, callback: 5, error: 6, payload: null });
    assert.deepEqual(await channel.response, { id: 5, data: { ok: true } });
  },
);
