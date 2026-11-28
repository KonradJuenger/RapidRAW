interface ParameterBase {
  id: string;
  label: string;
  default: number;
}

export type RenderPluginParameter = ParameterBase &
  (
    | { type: 'slider' | 'hidden'; min: number; max: number; step: number }
    | { type: 'dropdown' | 'segmented'; options: { label: string; value: number }[] }
    | { type: 'toggle' | 'color' }
  );

export type RenderPluginControlGroup =
  | { type: 'range'; label: string; parameters: [string, string] }
  | { type: 'colorWheel'; label: string; parameters: [string, string, string] }
  | { type: 'curve'; id: string; label: string; defaultPoints: Coord[] };

export function normalizePluginParameter(parameter: RenderPluginParameter, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return parameter.default;
  switch (parameter.type) {
    case 'dropdown':
    case 'segmented': {
      const choice = Math.fround(value);
      return parameter.options.find((option) => Math.fround(option.value) === choice)?.value ?? parameter.default;
    }
    case 'toggle': {
      const choice = Math.fround(value);
      return choice === 0 || choice === 1 ? choice : parameter.default;
    }
    case 'color':
      return Math.round(Math.min(0xffffff, Math.max(0, Math.fround(value))));
    default:
      return Math.min(parameter.max, Math.max(parameter.min, value));
  }
}

export interface RenderPlugin {
  id: string;
  version: number;
  name: string;
  stage: 'sceneLinear' | 'finishing';
  parameters: RenderPluginParameter[];
  controls?: RenderPluginControlGroup[];
  usesSeed: boolean;
  digest: string;
  hasPanel: boolean;
  enabled: boolean;
}

export interface RenderPluginEffect {
  id: string;
  pluginId: string;
  digest?: string;
  version: number;
  enabled: boolean;
  parameters: Record<string, number>;
  curves?: Record<string, Coord[]>;
  seed: number;
}
import type { Coord } from '../utils/adjustments';
