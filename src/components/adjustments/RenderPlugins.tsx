import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { confirm, open } from '@tauri-apps/plugin-dialog';
import { ArrowDown, ArrowUp, ChevronDown, CircleAlert, FolderOpen, Loader2, Shuffle, Trash2 } from 'lucide-react';
import { toast } from 'react-toastify';
import { v4 as uuidv4 } from 'uuid';
import { useToolVisibility } from '../../context/ToolVisibilityContext';
import { useSettingsStore } from '../../store/useSettingsStore';
import { Invokes } from '../../types/invokes';
import {
  normalizePluginParameter,
  type RenderPlugin,
  type RenderPluginEffect,
  type RenderPluginParameter,
} from '../../types/renderPlugins';
import { TextColors, TextVariants, TextWeights } from '../../types/typography';
import type { Adjustments } from '../../utils/adjustments';
import Dropdown from '../ui/Dropdown';
import Slider from '../ui/Slider';
import Switch from '../ui/Switch';
import Text from '../ui/Text';
import AdjustmentSubSection from './AdjustmentSubSection';
import RenderPluginPanel from './RenderPluginPanel';

interface Props {
  effects?: RenderPluginEffect[];
  order: number;
  setAdjustments(update: (current: Adjustments) => Adjustments): void;
  onDragStateChange?(dragging: boolean): void;
}

const pluginKey = (id: string, version: number) => `${id}:${version}`;
const seed = () => crypto.getRandomValues(new Uint32Array(1))[0];
const stageOrder = ['sceneLinear', 'finishing', undefined] as const;
const focusClass = 'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-text-primary';
const iconButtonClass = `grid size-7 shrink-0 place-items-center rounded-md text-text-secondary enabled:hover:bg-surface enabled:hover:text-text-primary disabled:opacity-35 ${focusClass}`;
const switchClass =
  'gap-2 rounded-md [overflow-wrap:anywhere] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-text-primary [&>div]:shrink-0';

function PluginControl({
  parameter,
  savedValue,
  onChange,
  onDragStateChange,
}: {
  parameter: RenderPluginParameter;
  savedValue: number | undefined;
  onChange(value: number): void;
  onDragStateChange?: Props['onDragStateChange'];
}) {
  const { label } = parameter;
  const value = normalizePluginParameter(parameter, savedValue);
  if (parameter.type === 'dropdown') {
    return (
      <div className="space-y-1">
        <Text variant={TextVariants.label} className="[overflow-wrap:anywhere]">
          {label}
        </Text>
        <Dropdown ariaLabel={label} options={parameter.options} value={value} onChange={onChange} />
      </div>
    );
  }
  if (parameter.type === 'toggle') {
    return (
      <Switch
        label={label}
        checked={value === 1}
        className={switchClass}
        onChange={(checked) => onChange(Number(checked))}
      />
    );
  }
  return (
    <Slider
      label={label}
      min={parameter.min}
      max={parameter.max}
      step={parameter.step}
      defaultValue={parameter.default}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
      onDragStateChange={onDragStateChange}
    />
  );
}

export default function RenderPlugins({ effects = [], order, setAdjustments, onDragStateChange }: Props) {
  const { t } = useTranslation();
  const [plugins, setPlugins] = useState<RenderPlugin[] | null>(null);
  const [installing, setInstalling] = useState(false);
  const [changingPackage, setChangingPackage] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const osPlatform = useSettingsStore((state) => state.osPlatform);
  const usesFileInput = osPlatform === 'android' || osPlatform === 'ios';
  const collapsed = useSettingsStore((state) =>
    state.appSettings?.adjustmentLayout?.collapsedTools?.includes('renderPlugins'),
  );
  const visibility = useToolVisibility('renderPlugins');
  const showPanels = !collapsed && visibility?.isVisible !== false;
  const installed = useMemo(
    () => new Map(plugins?.map((plugin) => [pluginKey(plugin.id, plugin.version), plugin])),
    [plugins],
  );
  const pluginFor = (effect: RenderPluginEffect) => installed.get(pluginKey(effect.pluginId, effect.version));
  const stageOf = (effect: RenderPluginEffect) => pluginFor(effect)?.stage;
  const stageLabel = (stage: RenderPlugin['stage']) =>
    stage === 'sceneLinear'
      ? t('adjustments.effects.renderPlugins.sceneLinear')
      : t('adjustments.effects.renderPlugins.finishing');
  const visibleEffects = Array.isArray(effects) ? effects : [];
  const groups = stageOrder.map((stage) => ({
    stage,
    effects: visibleEffects.filter((effect) => stageOf(effect) === stage),
  }));

  useEffect(() => {
    let mounted = true;
    invoke<RenderPlugin[]>(Invokes.ListRenderPlugins)
      .then((installed) => {
        if (mounted) setPlugins(installed);
      })
      .catch((error) => {
        if (mounted) {
          setPlugins([]);
          toast.error(String(error));
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  const updateEffects = (update: (effects: RenderPluginEffect[]) => RenderPluginEffect[]) => {
    setAdjustments((current) => ({
      ...current,
      pluginEffects: update(Array.isArray(current.pluginEffects) ? current.pluginEffects : []),
    }));
  };

  const rememberPackage = (plugin: RenderPlugin) => {
    const key = pluginKey(plugin.id, plugin.version);
    setPlugins((current) => {
      const packages = current ?? [];
      return packages.some((old) => pluginKey(old.id, old.version) === key)
        ? packages.map((old) => (pluginKey(old.id, old.version) === key ? plugin : old))
        : [...packages, plugin];
    });
  };

  const enablePackage = async ({ id, version }: RenderPlugin) => {
    setChangingPackage(true);
    try {
      rememberPackage(await invoke<RenderPlugin>(Invokes.SetRenderPluginEnabled, { id, version, enabled: true }));
    } catch (error) {
      toast.error(String(error));
    } finally {
      setChangingPackage(false);
    }
  };

  const uninstallPackage = async ({ id, version, name }: RenderPlugin) => {
    setChangingPackage(true);
    try {
      const confirmed = await confirm(t('adjustments.effects.renderPlugins.uninstallMessage', { name, version }), {
        title: t('adjustments.effects.renderPlugins.uninstall'),
        kind: 'warning',
        okLabel: t('adjustments.effects.renderPlugins.uninstall'),
      });
      if (!confirmed) return;
      await invoke(Invokes.UninstallRenderPlugin, { id, version });
      setPlugins((current) => current?.filter((plugin) => plugin.id !== id || plugin.version !== version) ?? []);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setChangingPackage(false);
    }
  };

  const updateEffect = (id: string, update: (effect: RenderPluginEffect) => RenderPluginEffect) => {
    updateEffects((current) => current.map((effect) => (effect.id === id ? update(effect) : effect)));
  };

  const moveEffect = (id: string, offset: number) => {
    updateEffects((current) => {
      const index = current.findIndex((effect) => effect.id === id);
      if (index < 0) return current;
      const stage = stageOf(current[index]);
      let nextIndex = index + offset;
      while (nextIndex >= 0 && nextIndex < current.length && stageOf(current[nextIndex]) !== stage) {
        nextIndex += offset;
      }
      if (nextIndex < 0 || nextIndex >= current.length) return current;
      const reordered = [...current];
      [reordered[index], reordered[nextIndex]] = [reordered[nextIndex], reordered[index]];
      return reordered;
    });
  };

  const install = async (load: () => Promise<RenderPlugin | null>) => {
    setInstalling(true);
    try {
      const plugin = await load();
      if (plugin) rememberPackage(plugin);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setInstalling(false);
    }
  };

  const installFromFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;
    void install(async () => {
      const manifest =
        files.length === 1 && files[0].name.toLowerCase().endsWith('.json')
          ? files[0]
          : files.find((file) => file.name === 'plugin.json');
      const shader = files.find((file) => file.name === 'effect.wgsl');
      const panel = files.find((file) => file.name === 'panel.html');
      if (!manifest || (files.length > 1 && (!shader || files.length !== (panel ? 3 : 2)))) {
        throw new Error(t('adjustments.effects.renderPlugins.selectFiles'));
      }
      const [contents, shaderSource, panelSource] = await Promise.all([manifest.text(), shader?.text(), panel?.text()]);
      return invoke<RenderPlugin>(Invokes.InstallRenderPlugin, { contents, shader: shaderSource, panel: panelSource });
    });
  };

  const choosePackage = () => {
    if (usesFileInput) {
      fileInput.current?.click();
      return;
    }
    void install(async () => {
      const manifestPath = await open({ title: installLabel, filters: [{ name: 'JSON', extensions: ['json'] }] });
      return manifestPath ? invoke<RenderPlugin>(Invokes.InstallRenderPlugin, { manifestPath }) : null;
    });
  };

  const add = (key: string) => {
    const plugin = installed.get(key);
    if (!plugin?.enabled) return;
    const effect = {
      id: uuidv4(),
      pluginId: plugin.id,
      version: plugin.version,
      enabled: true,
      parameters: Object.fromEntries(plugin.parameters.map((parameter) => [parameter.id, parameter.default])),
      seed: plugin.usesSeed ? seed() : 0,
    };
    updateEffects((current) => [...current, effect]);
  };

  const installLabel = t('adjustments.effects.renderPlugins.install');
  const addLabel = t('adjustments.effects.renderPlugins.add');
  const available = plugins?.filter((plugin) => plugin.enabled) ?? [];
  const busy = installing || changingPackage || plugins === null;
  const hasPlugins = available.length > 0;

  return (
    <AdjustmentSubSection id="renderPlugins" order={order} title={t('adjustments.effects.renderPlugins.title')}>
      <div className="@container space-y-4 px-1 pb-1" aria-busy={busy}>
        {usesFileInput && (
          <input
            ref={fileInput}
            type="file"
            multiple
            accept=".json,.wgsl,.html"
            className="hidden"
            onChange={installFromFiles}
          />
        )}
        <div className="flex flex-wrap items-stretch gap-2">
          {hasPlugins && (
            <Dropdown
              className="min-w-0 flex-1 basis-28"
              placeholder={addLabel}
              value={null}
              disabled={busy}
              onChange={add}
              options={available.map((plugin) => ({
                value: pluginKey(plugin.id, plugin.version),
                label: t('adjustments.effects.renderPlugins.option', {
                  name: plugin.name,
                  version: plugin.version,
                  stage: stageLabel(plugin.stage),
                }),
              }))}
            />
          )}
          <button
            type="button"
            className={`flex min-h-9 max-w-full grow items-center justify-center gap-2 rounded-md border border-border-color bg-surface px-2.5 py-1 text-sm text-text-primary enabled:hover:bg-card-active disabled:opacity-50 ${focusClass}`}
            disabled={busy}
            onClick={choosePackage}
          >
            {installing ? (
              <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <FolderOpen size={14} className="shrink-0" aria-hidden="true" />
            )}
            {installLabel}
          </button>
        </div>
        {Boolean(plugins?.length) && (
          <details className="group/packages border-b border-border-color pb-2">
            <summary
              className={`flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 rounded-sm text-sm text-text-secondary hover:text-text-primary [&::-webkit-details-marker]:hidden ${focusClass}`}
            >
              {t('adjustments.effects.renderPlugins.manage')}
              <ChevronDown size={14} className="shrink-0 group-open/packages:rotate-180" aria-hidden="true" />
            </summary>
            <ul className="mt-2 divide-y divide-border-color">
              {plugins?.map((plugin) => {
                const { id, version, name } = plugin;
                const label = t('adjustments.effects.renderPlugins.versionLabel', { name, version });
                return (
                  <li key={pluginKey(id, version)} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="min-w-0 text-sm text-text-primary [overflow-wrap:anywhere]">{label}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      {!plugin.enabled && (
                        <button
                          type="button"
                          className={`rounded-md px-2 py-1 text-xs text-text-secondary enabled:hover:bg-surface enabled:hover:text-text-primary disabled:opacity-50 ${focusClass}`}
                          disabled={busy}
                          onClick={() => void enablePackage(plugin)}
                        >
                          {t('adjustments.effects.renderPlugins.enable')}
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`${t('adjustments.effects.renderPlugins.uninstall')} ${label}`}
                        data-tooltip={t('adjustments.effects.renderPlugins.uninstall')}
                        className={iconButtonClass}
                        disabled={busy}
                        onClick={() => void uninstallPackage(plugin)}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </details>
        )}
        {groups
          .filter((group) => group.effects.length > 0)
          .map(({ stage, effects: groupEffects }) => (
            <div key={stage ?? 'missing'}>
              {stage && (
                <Text
                  as="h4"
                  variant={TextVariants.small}
                  weight={TextWeights.medium}
                  color={TextColors.secondary}
                  className="border-b border-border-color pb-1.5"
                >
                  {stageLabel(stage)}
                </Text>
              )}
              <ul className="divide-y divide-border-color">
                {groupEffects.map((effect, index) => {
                  const plugin = pluginFor(effect);
                  const label = t('adjustments.effects.renderPlugins.versionLabel', {
                    name: plugin?.name ?? effect.pluginId,
                    version: effect.version,
                  });
                  const showSeed = effect.enabled && plugin?.enabled && plugin.usesSeed;
                  const showPanel = showPanels && plugin?.hasPanel;
                  return (
                    <li key={effect.id} className="min-w-0 space-y-2 py-2">
                      <Switch
                        label={label}
                        checked={effect.enabled}
                        className={switchClass}
                        onChange={(enabled) => updateEffect(effect.id, (current) => ({ ...current, enabled }))}
                      />
                      {plugins !== null && !plugin?.enabled && (
                        <div className="flex items-start gap-2 rounded-md bg-surface p-2">
                          <CircleAlert size={14} className="mt-0.5 shrink-0 text-text-secondary" aria-hidden="true" />
                          <Text variant={TextVariants.small}>
                            {plugin
                              ? t('adjustments.effects.renderPlugins.disabled')
                              : effect.enabled
                                ? t('adjustments.effects.renderPlugins.missing')
                                : t('adjustments.effects.renderPlugins.unavailable')}
                          </Text>
                        </div>
                      )}
                      {effect.enabled &&
                        plugin?.enabled &&
                        plugin.parameters
                          .filter(({ type }) => type !== 'hidden')
                          .map((parameter) => (
                            <PluginControl
                              key={parameter.id}
                              parameter={parameter}
                              savedValue={effect.parameters?.[parameter.id]}
                              onChange={(value) =>
                                updateEffect(effect.id, (current) => ({
                                  ...current,
                                  parameters: { ...current.parameters, [parameter.id]: value },
                                }))
                              }
                              onDragStateChange={onDragStateChange}
                            />
                          ))}
                      {effect.enabled && plugin?.enabled && showPanel && (
                        <RenderPluginPanel plugin={plugin} effect={effect} />
                      )}
                      <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
                        {showSeed && (
                          <button
                            type="button"
                            aria-label={t('adjustments.effects.renderPlugins.rerollSeed')}
                            data-tooltip={t('adjustments.effects.renderPlugins.rerollSeed')}
                            className={`mr-auto flex min-h-7 max-w-full items-center gap-1.5 rounded-md px-1.5 text-left text-xs text-text-secondary hover:bg-surface hover:text-text-primary ${focusClass}`}
                            onClick={() => {
                              const nextSeed = seed();
                              updateEffect(effect.id, (current) => ({ ...current, seed: nextSeed }));
                            }}
                          >
                            <Shuffle size={13} className="shrink-0" aria-hidden="true" />
                            <span className="hidden @min-[240px]:inline">
                              {t('adjustments.effects.renderPlugins.rerollSeed')}
                            </span>
                          </button>
                        )}
                        <div className="flex shrink-0">
                          {groupEffects.length > 1 && (
                            <>
                              <button
                                type="button"
                                className={iconButtonClass}
                                aria-label={t('adjustments.effects.renderPlugins.moveUp')}
                                data-tooltip={t('adjustments.effects.renderPlugins.moveUp')}
                                disabled={index === 0}
                                onClick={() => moveEffect(effect.id, -1)}
                              >
                                <ArrowUp size={14} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className={iconButtonClass}
                                aria-label={t('adjustments.effects.renderPlugins.moveDown')}
                                data-tooltip={t('adjustments.effects.renderPlugins.moveDown')}
                                disabled={index === groupEffects.length - 1}
                                onClick={() => moveEffect(effect.id, 1)}
                              >
                                <ArrowDown size={14} aria-hidden="true" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className={iconButtonClass}
                            aria-label={t('adjustments.effects.renderPlugins.remove')}
                            data-tooltip={t('adjustments.effects.renderPlugins.remove')}
                            onClick={() => updateEffects((current) => current.filter(({ id }) => id !== effect.id))}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
      </div>
    </AdjustmentSubSection>
  );
}
