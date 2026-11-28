import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEditorActions } from '../../hooks/useEditorActions';
import { useEditorStore } from '../../store/useEditorStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import type { RenderPlugin, RenderPluginEffect } from '../../types/renderPlugins';
import { Invokes } from '../../types/invokes';
import type { Adjustments } from '../../utils/adjustments';
import { THEMES } from '../../utils/themes';
import pluginPanelBridge from './pluginPanelBridge.js?raw';

type PluginParameters = RenderPluginEffect['parameters'];

function withEffectParameters(adjustments: Adjustments, id: string, parameters: PluginParameters): Adjustments {
  const effects = adjustments.pluginEffects ?? [];
  const effect = effects.find((item) => item.id === id && item.enabled);
  if (!effect || Object.entries(parameters).every(([key, value]) => effect.parameters?.[key] === value)) {
    return adjustments;
  }
  return {
    ...adjustments,
    pluginEffects: effects.map((item) => (item === effect ? { ...item, parameters } : item)),
  };
}

function panelDocument(html: string) {
  return `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html { overflow: hidden; }
  body { display: flow-root; margin: 0; color: var(--app-text-primary); font: 14px system-ui, sans-serif; }
</style>
<script>${pluginPanelBridge}</script>
${html}`;
}

function PanelFrame({
  plugin,
  effect,
  source,
  imagePath,
}: {
  plugin: RenderPlugin;
  effect: RenderPluginEffect;
  source: string;
  imagePath: string;
}) {
  const { setAdjustments } = useEditorActions();
  const { i18n } = useTranslation();
  const theme = useSettingsStore((state) => state.theme);
  const variables = (THEMES.find((entry) => entry.id === theme) ?? THEMES[0]).cssVariables;
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const owner = useRef(Symbol());
  const connected = useRef(false);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const panel = owner.current;
    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.pluginEditRevision === previous.pluginEditRevision) return;
      const current = state.adjustments.pluginEffects?.find((item) => item.id === effect.id);
      port.current?.postMessage({
        type: 'state',
        parameters: current?.parameters ?? {},
        revision: state.pluginEditRevision,
      });
    });
    return () => {
      unsubscribe();
      port.current?.close();
      useEditorStore.getState().cancelPluginPreview(panel);
    };
  }, [effect.id]);

  useEffect(() => {
    port.current?.postMessage({ type: 'appearance', variables, locale: i18n.language });
  }, [variables, i18n.language]);

  const connect = () => {
    if (!frame.current?.contentWindow) return;
    if (connected.current) {
      // An installed panel has a single document. Discard its channel on navigation.
      port.current?.close();
      port.current = null;
      useEditorStore.getState().cancelPluginPreview(owner.current);
      return;
    }
    connected.current = true;
    const channel = new MessageChannel();
    port.current = channel.port1;
    channel.port1.onmessage = ({ data }) => {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'resize') {
        if (Number.isFinite(data.height)) setHeight(Math.max(0, Math.ceil(data.height)));
        return;
      }
      if (data.type !== 'preview' && data.type !== 'commit' && data.type !== 'cancel') return;
      const editor = useEditorStore.getState();
      if (
        data.revision !== editor.pluginEditRevision ||
        editor.selectedImage?.path !== imagePath ||
        !editor.selectedImage.isReady ||
        editor.showOriginal ||
        (editor.previewOverride !== null && editor.pluginPreview?.owner !== owner.current)
      )
        return;
      if (data.type === 'cancel') {
        editor.cancelPluginPreview(owner.current);
        return;
      }
      const current = editor.adjustments.pluginEffects?.find((item) => item.id === effect.id && item.enabled);
      if (!current || !data.parameters || typeof data.parameters !== 'object' || Array.isArray(data.parameters)) return;

      const parameters = Object.fromEntries(
        plugin.parameters.map(({ id, default: fallback, min, max }) => {
          const value = Object.hasOwn(data.parameters, id) ? data.parameters[id] : current.parameters?.[id];
          return [
            id,
            typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback,
          ];
        }),
      );
      if (data.type === 'commit') {
        editor.cancelPluginPreview(owner.current);
        setAdjustments((adjustments) => withEffectParameters(adjustments, effect.id, parameters), plugin.name);
        return;
      }
      const preview = withEffectParameters(editor.adjustments, effect.id, parameters);
      if (preview === editor.adjustments) {
        editor.cancelPluginPreview(owner.current);
        return;
      }
      editor.previewPluginEdit(owner.current, data.revision, preview);
    };
    frame.current.contentWindow.postMessage(
      {
        type: 'rapidraw:connect',
        version: 1,
        parameters: effect.parameters,
        revision: useEditorStore.getState().pluginEditRevision,
        variables,
        locale: i18n.language,
      },
      '*',
      [channel.port2],
    );
  };

  return (
    <iframe
      ref={frame}
      title={plugin.name}
      sandbox="allow-scripts"
      srcDoc={source}
      onLoad={connect}
      className="block w-full border-0"
      style={{ height }}
    />
  );
}

export default function RenderPluginPanel({ plugin, effect }: { plugin: RenderPlugin; effect: RenderPluginEffect }) {
  const imagePath = useEditorStore((state) => state.selectedImage?.path);
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { id, version } = plugin;
  useEffect(() => {
    let active = true;
    invoke<string>(Invokes.GetRenderPluginPanel, { id, version })
      .then((html) => {
        if (active) setSource(panelDocument(html));
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
    };
  }, [id, version]);
  if (error)
    return (
      <p role="alert" className="text-sm text-text-secondary">
        {error}
      </p>
    );
  if (!source) return <Loader2 aria-hidden="true" size={16} className="motion-safe:animate-spin" />;
  if (!imagePath) return null;
  return <PanelFrame key={imagePath} plugin={plugin} effect={effect} source={source} imagePath={imagePath} />;
}
