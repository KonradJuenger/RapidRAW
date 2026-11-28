import { useMemo } from 'react';
import { useSettingsStore } from '../../store/useSettingsStore';
import {
  normalizePluginParameter,
  type RenderPlugin,
  type RenderPluginControlGroup,
  type RenderPluginEffect,
  type RenderPluginParameter,
} from '../../types/renderPlugins';
import { TextVariants } from '../../types/typography';
import ColorField, { normalizeHexColor, useParsedTextField } from '../ui/ColorField';
import ColorWheel from '../ui/ColorWheel';
import Dropdown from '../ui/Dropdown';
import Slider from '../ui/Slider';
import Switch from '../ui/Switch';
import Text from '../ui/Text';
import { PointCurve } from './Curves';
import { DepthRangePicker } from './DepthRangePicker';

type Values = RenderPluginEffect['parameters'];
type Curves = NonNullable<RenderPluginEffect['curves']>;
type DragStateChange = (dragging: boolean) => void;

export const pluginSwitchClass =
  'gap-2 rounded-md [overflow-wrap:anywhere] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-text-primary [&>div]:shrink-0';

function ColorControl({ label, value, onChange }: { label: string; value: number; onChange(value: number): void }) {
  const color = `#${value.toString(16).padStart(6, '0')}`;
  const changeColor = (hex: string) => onChange(Number.parseInt(hex.slice(1), 16));
  const field = useParsedTextField(color, changeColor, normalizeHexColor);
  return <ColorField label={label} color={color} field={field} onColorChange={changeColor} disabled={false} />;
}

function ScalarControl({
  parameter,
  savedValue,
  onChange,
  onDragStateChange,
}: {
  parameter: RenderPluginParameter;
  savedValue: number | undefined;
  onChange(value: number): void;
  onDragStateChange?: DragStateChange;
}) {
  const { label } = parameter;
  const value = normalizePluginParameter(parameter, savedValue);
  switch (parameter.type) {
    case 'dropdown':
      return (
        <div className="space-y-1">
          <Text variant={TextVariants.label} className="[overflow-wrap:anywhere]">
            {label}
          </Text>
          <Dropdown ariaLabel={label} options={parameter.options} value={value} onChange={onChange} />
        </div>
      );
    case 'segmented':
      return (
        <fieldset className="min-w-0 space-y-1">
          <Text as="legend" variant={TextVariants.label} className="[overflow-wrap:anywhere]">
            {label}
          </Text>
          <div className="flex flex-wrap gap-1 rounded-md bg-surface p-1">
            {parameter.options.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={value === option.value}
                onClick={() => onChange(option.value)}
                className="min-w-0 grow rounded-md px-2 py-1.5 text-sm text-text-secondary [overflow-wrap:anywhere] hover:bg-bg-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-accent aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-button-text"
              >
                {option.label}
              </button>
            ))}
          </div>
        </fieldset>
      );
    case 'toggle':
      return (
        <Switch
          label={label}
          checked={value === 1}
          className={pluginSwitchClass}
          onChange={(checked) => onChange(Number(checked))}
        />
      );
    case 'color':
      return <ColorControl label={label} value={value} onChange={onChange} />;
    case 'slider':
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
    default:
      return null;
  }
}

type BoundParameter = Extract<RenderPluginParameter, { type: 'slider' | 'hidden' }>;

function CompoundControl({
  group,
  bindings,
  savedValues,
  onChange,
  onDragStateChange,
}: {
  group: Exclude<RenderPluginControlGroup, { type: 'curve' }>;
  bindings: BoundParameter[];
  savedValues: Values | undefined;
  onChange(patch: Values): void;
  onDragStateChange?: DragStateChange;
}) {
  const defaults = bindings.map((parameter) => parameter.default);
  const values = bindings.map((parameter) => normalizePluginParameter(parameter, savedValues?.[parameter.id]));
  const update = (next: number[]) => onChange(Object.fromEntries(bindings.map(({ id }, index) => [id, next[index]])));
  const [first] = bindings;
  const [a, b, c] = values;
  if (group.type === 'colorWheel') {
    const [hue, saturation, luminance] = defaults;
    return (
      <ColorWheel
        label={group.label}
        defaultValue={{ hue, saturation, luminance }}
        value={{ hue: a, saturation: b, luminance: c }}
        onChange={(value) => update([value.hue, value.saturation, value.luminance])}
        onDragStateChange={onDragStateChange}
        isExpanded
      />
    );
  }
  const { min, max, step } = first;
  const span = max - min;
  const percent = (value: number) => ((value - min) / span) * 100;
  const decimal = (position: number) => Number((min + (position / 100) * span).toPrecision(12));
  return (
    <DepthRangePicker
      range={{ label: group.label, min, max, step, onReset: () => update(defaults) }}
      minDepth={percent(Math.min(a, b))}
      maxDepth={percent(Math.max(a, b))}
      minFade={0}
      maxFade={0}
      onChange={({ minDepth, maxDepth }) => update([decimal(minDepth), decimal(maxDepth)])}
      onDragStateChange={onDragStateChange}
    />
  );
}

export default function RenderPluginControls({
  plugin,
  values,
  curves,
  onChange,
  onCurveChange,
  onDragStateChange,
}: {
  plugin: RenderPlugin;
  values: Values | undefined;
  curves: Curves | undefined;
  onChange(patch: Values): void;
  onCurveChange(id: string, points: Curves[string]): void;
  onDragStateChange?: DragStateChange;
}) {
  const theme = useSettingsStore((state) => state.theme);
  const hidden = useMemo(
    () =>
      new Map(
        plugin.parameters.flatMap((parameter) =>
          parameter.type === 'hidden' ? [[parameter.id, parameter] as const] : [],
        ),
      ),
    [plugin.parameters],
  );

  return (
    <>
      {plugin.parameters
        .filter(({ type }) => type !== 'hidden')
        .map((parameter) => (
          <ScalarControl
            key={parameter.id}
            parameter={parameter}
            savedValue={values?.[parameter.id]}
            onChange={(value) => onChange({ [parameter.id]: value })}
            onDragStateChange={onDragStateChange}
          />
        ))}
      {plugin.controls?.map((group) => {
        if (group.type === 'curve') {
          const saved = Object.hasOwn(curves ?? {}, group.id) ? curves?.[group.id] : undefined;
          const points =
            Array.isArray(saved) &&
            saved.length >= 2 &&
            saved.every(
              (point, index) =>
                point &&
                point.x >= 0 &&
                point.x <= 255 &&
                point.y >= 0 &&
                point.y <= 255 &&
                (index === 0 || Math.fround(saved[index - 1].x) < Math.fround(point.x)),
            )
              ? saved
              : group.defaultPoints;
          return (
            <PointCurve
              key={`curve:${group.id}`}
              label={group.label}
              points={points}
              defaultPoints={group.defaultPoints}
              theme={theme}
              onChange={(next) => onCurveChange(group.id, next)}
              onDragStateChange={onDragStateChange}
            />
          );
        }
        const bindings = group.parameters.map((id) => hidden.get(id)!);
        return (
          <CompoundControl
            key={group.parameters[0]}
            group={group}
            bindings={bindings}
            savedValues={values}
            onChange={onChange}
            onDragStateChange={onDragStateChange}
          />
        );
      })}
    </>
  );
}
