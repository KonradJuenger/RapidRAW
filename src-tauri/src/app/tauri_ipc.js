// Adapted from Tauri 2.12's ipc-protocol.js and process-ipc-message-fn.js.
// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0 OR MIT

(() => {
  // Some system webviews run initialization scripts inside iframes too.
  // Only the top-level document can use the native invoke key.
  if (window !== window.top) return;

  const invokeKey = __INVOKE_KEY__;
  const isAndroid = __RAPIDRAW_ANDROID__;
  const fetchChannelData = 'plugin:__TAURI_CHANNEL__|fetch';
  let protocolFailed = false;

  function encode(payload) {
    if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload) || Array.isArray(payload)) {
      return { contentType: 'application/octet-stream', data: payload };
    }
    const data = JSON.stringify(payload, (_key, value) => {
      if (value instanceof Map) return Object.fromEntries(value);
      if (value instanceof Uint8Array) return Array.from(value);
      if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
      if (value !== null && typeof value === 'object' && '__TAURI_TO_IPC_KEY__' in value) {
        return value.__TAURI_TO_IPC_KEY__();
      }
      return value;
    });
    return { contentType: 'application/json', data };
  }

  function send(message) {
    const { cmd, callback, error, payload, options } = message;
    const internals = window.__TAURI_INTERNALS__;
    if (!protocolFailed && (!isAndroid || cmd === fetchChannelData)) {
      const { contentType, data } = encode(payload);
      const headers = new Headers(options?.headers ?? {});
      headers.set('Content-Type', contentType);
      headers.set('Tauri-Callback', callback);
      headers.set('Tauri-Error', error);
      headers.set('Tauri-Invoke-Key', invokeKey);

      fetch(internals.convertFileSrc(cmd, 'ipc'), { method: 'POST', body: data, headers })
        .then(async (response) => {
          const callbackId = response.headers.get('Tauri-Response') === 'ok' ? callback : error;
          // Android can append a second content type to this header.
          const type = response.headers.get('content-type')?.split(',')[0];
          if (type === 'application/json') return [callbackId, await response.json()];
          if (type === 'text/plain') return [callbackId, await response.text()];
          return [callbackId, await response.arrayBuffer()];
        })
        .then(
          ([callbackId, data]) => internals.runCallback(callbackId, data),
          () => {
            protocolFailed = true;
            send(message);
          },
        );
      return;
    }

    const { data } = encode({
      cmd,
      callback,
      error,
      options: { ...options, customProtocolIpcBlocked: protocolFailed },
      payload,
      __TAURI_INVOKE_KEY__: invokeKey,
    });
    window.ipc.postMessage(data);
  }

  Object.defineProperty(window.__TAURI_INTERNALS__, 'postMessage', { value: send });
})();
