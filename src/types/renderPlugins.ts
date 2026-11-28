interface ParameterBase {
  id: string;
  label: string;
  default: number;
}

export type RenderPluginParameter = ParameterBase &
  (
    | { type: 'slider' | 'hidden'; min: number; max: number; step: number }
    | { type: 'dropdown'; options: { label: string; value: number }[] }
    | { type: 'toggle' }
  );

export function normalizePluginParameter(parameter: RenderPluginParameter, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return parameter.default;
  if (parameter.type === 'dropdown') {
    const choice = Math.fround(value);
    return parameter.options.find((option) => Math.fround(option.value) === choice)?.value ?? parameter.default;
  }
  if (parameter.type === 'toggle') {
    const choice = Math.fround(value);
    return choice === 0 || choice === 1 ? choice : parameter.default;
  }
  return Math.min(parameter.max, Math.max(parameter.min, value));
}

export interface RenderPlugin {
  id: string;
  version: number;
  name: string;
  stage: 'sceneLinear' | 'finishing';
  parameters: RenderPluginParameter[];
  usesSeed: boolean;
  hasPanel: boolean;
  enabled: boolean;
}

export interface RenderPluginEffect {
  id: string;
  pluginId: string;
  version: number;
  enabled: boolean;
  parameters: Record<string, number>;
  seed: number;
}
