export interface RenderPluginParameter {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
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
