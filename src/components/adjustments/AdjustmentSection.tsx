import { useMemo } from 'react';
import BasicAdjustments from './Basic';
import CurveGraph from './Curves';
import ColorPanel from './Color';
import DetailsPanel from './Details';
import EffectsPanel from './Effects';
import { ActiveTools, Adjustments, hasRenderPluginEffects } from '../../utils/adjustments';
import { ToolVisibilityContext } from '../../context/ToolVisibilityContext';

const SECTION_COMPONENTS: Record<string, any> = {
  basic: BasicAdjustments,
  curves: CurveGraph,
  color: ColorPanel,
  details: DetailsPanel,
  effects: EffectsPanel,
};

interface AdjustmentSectionProps {
  sectionName: string;
  activeTools: ActiveTools;
  adjustments: Adjustments;
  isForMask?: boolean;
  onToggleTool(id: string): void;
  [key: string]: unknown;
}

export default function AdjustmentSection({
  sectionName,
  activeTools,
  onToggleTool,
  isForMask = false,
  adjustments,
  ...sectionProps
}: AdjustmentSectionProps) {
  const includeRenderPlugins = !isForMask && hasRenderPluginEffects(adjustments);
  const contextValue = useMemo(
    () => ({ activeTools, onToggleTool, section: sectionName, includeRenderPlugins }),
    [activeTools, onToggleTool, sectionName, includeRenderPlugins],
  );
  const SectionComponent = SECTION_COMPONENTS[sectionName];

  return (
    <ToolVisibilityContext.Provider value={contextValue}>
      <SectionComponent {...sectionProps} adjustments={adjustments} isForMask={isForMask} />
    </ToolVisibilityContext.Provider>
  );
}
