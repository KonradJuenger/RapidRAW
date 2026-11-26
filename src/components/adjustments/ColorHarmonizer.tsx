import { useEffect, useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import Dropdown from '../ui/Dropdown';
import Slider from '../ui/Slider';
import {
  HARMONY_RULES,
  buildHarmonyMesh,
  createHarmonizer,
  harmonyNodes,
  harmonyGuideWidths,
  moveHarmonyNode,
  type HarmonizerState,
  type HarmonyRule,
} from '../../utils/colorHarmonizer';
import type { Adjustments } from '../../utils/adjustments';
import {
  OKLAB_COLOR_SPACE,
  RAPIDRAW_DISPLAY_SRGB_D65,
  warperCoordinatesToGamutMappedWorkingRgb,
} from '../../utils/colorWarper';
import { useEditorStore } from '../../store/useEditorStore';

const EMPTY_POINTS: [number, number, number][] = [];

function hueColor(hue: number): string {
  const angle = (hue * Math.PI) / 180;
  const { rgb } = warperCoordinatesToGamutMappedWorkingRgb(RAPIDRAW_DISPLAY_SRGB_D65, OKLAB_COLOR_SPACE, [
    0.7,
    0.14 * Math.cos(angle),
    0.14 * Math.sin(angle),
  ]);
  return `rgb(${rgb.map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255)).join(' ')})`;
}

interface Props {
  adjustments: Adjustments;
  setAdjustments(value: Partial<Adjustments> | ((previous: Adjustments) => Adjustments)): void;
  onDragStateChange?(dragging: boolean): void;
}
export default function ColorHarmonizer({ adjustments, setAdjustments, onDragStateChange }: Props) {
  const { t } = useTranslation();
  const state = adjustments.colorWarper.harmonizer ?? createHarmonizer();
  const points = useEditorStore((s) => s.colorWarperDistribution?.points ?? EMPTY_POINTS);
  const nodes = harmonyNodes(state);
  const guideWidths = harmonyGuideWidths(state);
  const drag = useRef<{ pointerId: number; index: number; startHue: number; startAngle: number } | null>(null);
  const draggingCallback = useRef(onDragStateChange);
  draggingCallback.current = onDragStateChange;
  useEffect(
    () => () => {
      if (drag.current) draggingCallback.current?.(false);
    },
    [],
  );

  const applyNodeHue = (index: number, hue: number) => {
    setAdjustments((previous) => {
      const current = previous.colorWarper.harmonizer ?? createHarmonizer();
      const next = moveHarmonyNode(current, index, hue);
      if (next === current) return previous;
      next.polar = buildHarmonyMesh(next);
      return { ...previous, colorWarper: { ...previous.colorWarper, harmonizer: next } };
    });
  };
  const pointerHue = (event: PointerEvent<SVGCircleElement>) => {
    const svg = event.currentTarget.ownerSVGElement;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = rect.top + rect.height / 2 - event.clientY;
    if (Math.hypot(dx, dy) < 2) return null;
    return (Math.atan2(dy, dx) * 180) / Math.PI;
  };
  const beginDrag = (event: PointerEvent<SVGCircleElement>, index: number) => {
    if (event.button !== 0 || drag.current) return;
    const angle = pointerHue(event);
    if (angle === null) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, index, startHue: nodes[index], startAngle: angle };
    onDragStateChange?.(true);
  };
  const moveDrag = (event: PointerEvent<SVGCircleElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const angle = pointerHue(event);
    if (angle === null) return;
    const delta = ((angle - active.startAngle + 540) % 360) - 180;
    const hue = active.startHue + delta;
    applyNodeHue(active.index, event.shiftKey ? Math.round(hue * 10) / 10 : Math.round(hue));
  };
  const finishDrag = (event: PointerEvent<SVGCircleElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    onDragStateChange?.(false);
  };
  const handleKey = (event: KeyboardEvent<SVGCircleElement>, index: number) => {
    const direction =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? -1
          : 0;
    if (!direction) return;
    event.preventDefault();
    applyNodeHue(index, nodes[index] + direction * (event.shiftKey ? 10 : 1));
  };
  const update = (change: Partial<HarmonizerState>) => {
    setAdjustments((previous) => {
      const next = { ...(previous.colorWarper.harmonizer ?? createHarmonizer()), ...change };
      next.polar = buildHarmonyMesh(next);
      const result = { ...previous, colorWarper: { ...previous.colorWarper, harmonizer: next } };
      return result;
    });
  };
  const slider = (
    key: keyof HarmonizerState,
    label: string,
    min: number,
    max: number,
    step: number,
    value: number,
    suffix = '',
    defaultValue = 0,
  ) => (
    <Slider
      label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      suffix={suffix}
      defaultValue={defaultValue}
      onDragStateChange={onDragStateChange}
      onChange={(e) => update({ [key]: Number(e.target.value) })}
    />
  );
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <svg
        viewBox="0 0 240 240"
        className="w-full max-w-[280px] self-center rounded-md bg-bg-primary border border-border-color touch-none select-none"
        role="group"
        aria-label={t('adjustments.colorWarper.harmonyPlot')}
      >
        {[30, 60, 90].map((r) => (
          <circle key={r} cx="120" cy="120" r={r} fill="none" stroke="currentColor" opacity="0.2" />
        ))}
        {points.slice(0, 8192).map(([l, a, b], i) => (
          <circle
            key={i}
            cx={120 + a * (95 / state.polar.chromaLimit)}
            cy={120 - b * (95 / state.polar.chromaLimit)}
            r="0.8"
            fill="currentColor"
            opacity={0.18 + Math.min(0.35, l * 0.35)}
          />
        ))}
        {nodes.map((node, i) => {
          const angle = (node * Math.PI) / 180;
          const [before, after] = guideWidths[i];
          const startAngle = ((node - before) * Math.PI) / 180;
          const endAngle = ((node + after) * Math.PI) / 180;
          const startX = 120 + Math.cos(startAngle) * 95;
          const startY = 120 - Math.sin(startAngle) * 95;
          const endX = 120 + Math.cos(endAngle) * 95;
          const endY = 120 - Math.sin(endAngle) * 95;
          const largeArc = before + after > 180 ? 1 : 0;
          return (
            <g key={i}>
              {before + after >= 359.999 ? (
                <circle
                  cx="120"
                  cy="120"
                  r="95"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="0.8"
                  opacity="0.75"
                  pointerEvents="none"
                />
              ) : (
                <path
                  d={`M 120 120 L ${startX} ${startY} A 95 95 0 ${largeArc} 0 ${endX} ${endY} Z`}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="0.8"
                  opacity="0.75"
                  pointerEvents="none"
                />
              )}
              <circle
                cx={120 + Math.cos(angle) * 95}
                cy={120 - Math.sin(angle) * 95}
                r="11"
                fill="transparent"
                stroke="transparent"
                strokeWidth="1.5"
                className="cursor-grab active:cursor-grabbing focus:outline-none focus:stroke-accent"
                role="slider"
                tabIndex={0}
                aria-label={t('adjustments.colorWarper.harmonyNode', { number: i + 1 })}
                aria-valuemin={0}
                aria-valuemax={360}
                aria-valuenow={Math.round(node)}
                aria-valuetext={`${Math.round(node)}°`}
                onPointerDown={(event) => beginDrag(event, i)}
                onPointerMove={moveDrag}
                onPointerUp={finishDrag}
                onPointerCancel={finishDrag}
                onLostPointerCapture={finishDrag}
                onKeyDown={(event) => handleKey(event, i)}
              />
              <circle
                cx={120 + Math.cos(angle) * 95}
                cy={120 - Math.sin(angle) * 95}
                r="5"
                fill={hueColor(node)}
                stroke="currentColor"
                strokeWidth="1.5"
                pointerEvents="none"
              />
            </g>
          );
        })}
      </svg>
      <label className="text-xs text-text-secondary">{t('adjustments.colorWarper.harmonyRule')}</label>
      <Dropdown
        className="w-full"
        triggerClassName="bg-surface"
        value={state.rule}
        options={[...(Object.keys(HARMONY_RULES) as Array<keyof typeof HARMONY_RULES>), 'custom' as const].map(
          (value) => ({ value, label: t(`adjustments.colorWarper.harmonyRules.${value}`) }),
        )}
        onChange={(value) => {
          if (value === 'custom' && state.rule !== 'custom') {
            const customHues = [...state.customHues];
            nodes.forEach((hue, i) => {
              customHues[i] = hue;
            });
            update({ rule: 'custom', count: Math.max(2, nodes.length), customHues });
          } else update({ rule: value as HarmonyRule });
        }}
      />
      {state.rule === 'custom' ? (
        <>
          {slider('count', t('adjustments.colorWarper.harmonyCount'), 2, 4, 1, state.count, '', 4)}
          {nodes.map((hue, i) => (
            <Slider
              key={i}
              label={t('adjustments.colorWarper.harmonyNode', { number: i + 1 })}
              min={0}
              max={360}
              step={1}
              value={hue}
              suffix="°"
              onDragStateChange={onDragStateChange}
              onChange={(e) => {
                const customHues = [...state.customHues];
                customHues[i] = Number(e.target.value);
                update({ customHues });
              }}
            />
          ))}
        </>
      ) : (
        slider('anchor', t('adjustments.colorWarper.harmonyAnchor'), 0, 360, 1, state.anchor, '°', 30)
      )}
      {slider('strength', t('adjustments.colorWarper.harmonyStrength'), 0, 1, 0.01, state.strength)}
      {slider('width', t('adjustments.colorWarper.harmonyWidth'), 0.25, 4, 0.05, state.width, '', 1)}
      {slider('protection', t('adjustments.colorWarper.harmonyProtection'), 0, 1, 0.01, state.protection, '', 0.5)}
      <details className="group border-t border-border-color pt-2">
        <summary className="cursor-pointer text-xs text-text-secondary hover:text-text-primary">
          {t('adjustments.colorWarper.harmonySaturationTitle')}
        </summary>
        <div className="flex min-w-0 flex-col gap-3 pt-3">
          {nodes.map((node, i) => (
            <div key={i} className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className="h-3 w-3 shrink-0 rounded-full"
                style={{ backgroundColor: hueColor(node) }}
              />
              <div className="min-w-0 flex-1">
                <Slider
                  label={t('adjustments.colorWarper.harmonySaturation', { number: i + 1 })}
                  min={0}
                  max={2}
                  step={0.01}
                  value={state.saturations[i]}
                  defaultValue={1}
                  onDragStateChange={onDragStateChange}
                  onChange={(e) => {
                    const saturations = [...state.saturations];
                    saturations[i] = Number(e.target.value);
                    update({ saturations });
                  }}
                />
              </div>
            </div>
          ))}
          <p className="text-xs text-text-secondary">{t('adjustments.colorWarper.harmonyHelp')}</p>
        </div>
      </details>
    </div>
  );
}
