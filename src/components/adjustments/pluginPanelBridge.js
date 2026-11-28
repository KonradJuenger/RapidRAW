(() => {
  let port;
  let resolveReady;
  let parameters = {};
  let revision = 0;
  let gestureRevision;
  const listeners = new Set();
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  const publish = (value, editRevision) => {
    parameters = value ?? {};
    revision = editRevision;
    for (const listener of listeners) listener({ ...parameters });
  };
  const applyAppearance = ({ variables, locale }) => {
    for (const [key, value] of Object.entries(variables)) {
      document.documentElement.style.setProperty(key, value);
    }
    document.documentElement.lang = locale;
  };

  const connect = (event) => {
    if (event.source !== window.parent || event.data?.type !== 'rapidraw:connect' || event.data.version !== 1) return;
    const channel = event.ports[0];
    if (!channel) return;
    window.removeEventListener('message', connect);
    port = channel;
    applyAppearance(event.data);
    port.onmessage = ({ data }) => {
      if (data.type === 'state') publish(data.parameters, data.revision);
      if (data.type === 'appearance') applyAppearance(data);
    };
    publish(event.data.parameters, event.data.revision);
    resolveReady();
    const resize = new ResizeObserver(() => {
      const body = document.body;
      const height = Math.max(body.scrollHeight, body.getBoundingClientRect().height);
      port.postMessage({ type: 'resize', height });
    });
    resize.observe(document.body, { box: 'border-box' });
  };
  window.addEventListener('message', connect);

  const send = (type, values) => port?.postMessage({ type, parameters: values, revision: gestureRevision ?? revision });
  const finish = (type, values) => {
    send(type, values);
    gestureRevision = undefined;
  };
  Object.defineProperty(window, 'rapidraw', {
    value: Object.freeze({
      getState: async () => {
        await ready;
        return { ...parameters };
      },
      onState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      preview: (values) => {
        gestureRevision ??= revision;
        send('preview', values);
      },
      commit: (values) => finish('commit', values),
      cancel: () => finish('cancel'),
    }),
  });
})();
