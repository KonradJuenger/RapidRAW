import { type PointerEvent as ReactPointerEvent, useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Text from '../ui/Text';
import { TextVariants } from '../../types/typography';

export function DepthRangePicker({
  minDepth,
  maxDepth,
  minFade,
  maxFade,
  defaultMinDepth = 20,
  defaultMaxDepth = 100,
  defaultMinFade = 15,
  defaultMaxFade = 15,
  range,
  onChange,
  onDragStateChange,
}: {
  minDepth: number;
  maxDepth: number;
  minFade: number;
  maxFade: number;
  defaultMinDepth?: number;
  defaultMaxDepth?: number;
  defaultMinFade?: number;
  defaultMaxFade?: number;
  range?: { label: string; min: number; max: number; step: number; onReset(): void };
  onChange: (values: { minDepth: number; maxDepth: number; minFade: number; maxFade: number }) => void;
  onDragStateChange?: (isDragging: boolean) => void;
}) {
  const { t } = useTranslation();
  const trackRef = useRef<HTMLDivElement>(null);
  const [activeHandle, setActiveHandle] = useState<string | null>(null);
  const [dragValues, setDragValues] = useState<{
    minDepth: number;
    maxDepth: number;
    minFade: number;
    maxFade: number;
  } | null>(null);
  const rafRef = useRef<number>(0);
  const cleanupDrag = useRef<(() => void) | null>(null);
  const [isLabelHovered, setIsLabelHovered] = useState(false);

  const vals = dragValues ?? { minDepth, maxDepth, minFade, maxFade };
  const stepPercent = range ? (range.step / (range.max - range.min)) * 100 : 1;
  const snap = (delta: number) => (range ? Math.round(delta / stepPercent) * stepPercent : delta);
  const fadeLeftEdge = Math.max(0, vals.minDepth - vals.minFade);
  const fadeRightEdge = Math.min(100, vals.maxDepth + vals.maxFade);

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      cleanupDrag.current?.();
    };
  }, []);

  const getVal = (e: { clientX: number }): number => {
    if (!trackRef.current) return 0;
    const rect = trackRef.current.getBoundingClientRect();
    const percent = ((e.clientX - rect.left) / rect.width) * 100;
    return Math.max(0, Math.min(100, range ? percent : Math.round(percent)));
  };

  const compute = (
    handle: string,
    val: number,
    init: { minDepth: number; maxDepth: number; minFade: number; maxFade: number; startVal: number },
  ): { minDepth: number; maxDepth: number; minFade: number; maxFade: number } => {
    switch (handle) {
      case 'minDepth': {
        const next = val === 0 ? 0 : init.minDepth + snap(val - init.minDepth);
        const v = Math.max(0, Math.min(next, init.maxDepth));
        return { minDepth: v, maxDepth: init.maxDepth, minFade: Math.min(init.minFade, v), maxFade: init.maxFade };
      }
      case 'maxDepth': {
        const next = val === 100 ? 100 : init.maxDepth + snap(val - init.maxDepth);
        const v = Math.max(init.minDepth, Math.min(100, next));
        return {
          minDepth: init.minDepth,
          maxDepth: v,
          minFade: init.minFade,
          maxFade: Math.min(init.maxFade, 100 - v),
        };
      }
      case 'fadeLeft': {
        const edge = Math.max(0, Math.min(val, init.minDepth));
        return {
          minDepth: init.minDepth,
          maxDepth: init.maxDepth,
          minFade: init.minDepth - edge,
          maxFade: init.maxFade,
        };
      }
      case 'fadeRight': {
        const edge = Math.max(init.maxDepth, Math.min(100, val));
        return {
          minDepth: init.minDepth,
          maxDepth: init.maxDepth,
          minFade: init.minFade,
          maxFade: edge - init.maxDepth,
        };
      }
      case 'range': {
        const delta = snap(val - init.startVal);
        const width = init.maxDepth - init.minDepth;
        let nMin = init.minDepth + delta;
        let nMax = init.maxDepth + delta;
        if (!range) {
          nMin = Math.round(nMin);
          nMax = Math.round(nMax);
        }
        if (nMin < 0) {
          nMin = 0;
          nMax = width;
        }
        if (nMax > 100) {
          nMax = 100;
          nMin = 100 - width;
        }
        return {
          minDepth: nMin,
          maxDepth: nMax,
          minFade: Math.min(init.minFade, nMin),
          maxFade: Math.min(init.maxFade, 100 - nMax),
        };
      }
      default:
        return { minDepth: init.minDepth, maxDepth: init.maxDepth, minFade: init.minFade, maxFade: init.maxFade };
    }
  };

  const beginDrag = (handle: string) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (cleanupDrag.current) return;
    e.preventDefault();
    e.stopPropagation();
    setActiveHandle(handle);
    onDragStateChange?.(true);

    const init = { ...vals, startVal: getVal(e) };
    let latest = { ...vals };
    let pending = false;
    const pointerId = e.pointerId;
    const previousTouchAction = document.documentElement.style.touchAction;
    const previousUserSelect = document.documentElement.style.userSelect;

    const target = e.currentTarget;

    target.setPointerCapture?.(pointerId);
    document.documentElement.style.touchAction = 'none';
    document.documentElement.style.userSelect = 'none';

    const onMove = (me: PointerEvent) => {
      if (me.pointerId !== pointerId) return;
      if (me.cancelable) me.preventDefault();
      latest = compute(handle, getVal(me), init);
      setDragValues(latest);

      if (!pending) {
        pending = true;
        rafRef.current = requestAnimationFrame(() => {
          onChange(latest);
          pending = false;
        });
      }
    };

    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      setActiveHandle(null);
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      onChange(latest);
      cleanupDrag.current?.();
      setDragValues(null);
    };

    cleanupDrag.current = () => {
      cleanupDrag.current = null;
      onDragStateChange?.(false);
      document.documentElement.style.touchAction = previousTouchAction;
      document.documentElement.style.userSelect = previousUserSelect;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
    };

    document.addEventListener('pointermove', onMove, { passive: false });
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  };

  const handleColor = (handle: string, isMain: boolean) =>
    activeHandle === handle
      ? 'var(--color-accent, #818cf8)'
      : isMain
        ? 'rgba(255,255,255,0.85)'
        : 'rgba(255,255,255,0.45)';

  const handleReset = () => {
    if (range) {
      range.onReset();
      return;
    }
    onChange({
      minDepth: defaultMinDepth,
      maxDepth: defaultMaxDepth,
      minFade: defaultMinFade,
      maxFade: defaultMaxFade,
    });
  };

  const isDragging = activeHandle !== null;
  const title = range?.label ?? t('editor.masks.depthRange.title');
  const format = (percent: number) =>
    range ? Number((range.min + (percent / 100) * (range.max - range.min)).toPrecision(8)) : percent;

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-label={`${t('editor.masks.depthRange.reset')} ${title}`}
        className="grid w-fit cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-accent"
        onClick={handleReset}
        onMouseEnter={() => setIsLabelHovered(true)}
        onMouseLeave={() => setIsLabelHovered(false)}
      >
        <Text
          variant={TextVariants.label}
          aria-hidden={isLabelHovered}
          className={`col-start-1 row-start-1 select-none transition-opacity duration-200 ease-in-out ${
            isLabelHovered ? 'opacity-0' : 'opacity-100'
          }`}
        >
          {title}
        </Text>
        <Text
          variant={TextVariants.label}
          aria-hidden={!isLabelHovered}
          className={`col-start-1 row-start-1 text-accent! select-none transition-opacity duration-200 ease-in-out pointer-events-none ${
            isLabelHovered ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {t('editor.masks.depthRange.reset')}
        </Text>
      </button>
      <div ref={trackRef} className="relative rounded-md overflow-hidden mt-2 select-none" style={{ height: 44 }}>
        {isDragging && (
          <div
            className="fixed inset-0 z-9999"
            style={{ cursor: activeHandle === 'range' ? 'grabbing' : 'ew-resize' }}
          />
        )}

        <div
          className="absolute inset-0"
          style={{
            background: 'linear-gradient(to right, #ddd 0%, #bbb 20%, #999 35%, #666 55%, #333 80%, #111 100%)',
          }}
        />
        <div
          className="absolute inset-y-0 left-0 bg-black/60 pointer-events-none"
          style={{ width: `${fadeLeftEdge}%` }}
        />
        <div
          className="absolute inset-y-0 right-0 bg-black/60 pointer-events-none"
          style={{ width: `${100 - fadeRightEdge}%` }}
        />

        {vals.minFade > 0.5 && (
          <div
            className="absolute inset-y-0 pointer-events-none"
            style={{
              left: `${fadeLeftEdge}%`,
              width: `${vals.minFade}%`,
              background: 'linear-gradient(to right, rgba(0,0,0,0.6), transparent)',
            }}
          />
        )}
        {vals.maxFade > 0.5 && (
          <div
            className="absolute inset-y-0 pointer-events-none"
            style={{
              left: `${vals.maxDepth}%`,
              width: `${vals.maxFade}%`,
              background: 'linear-gradient(to right, transparent, rgba(0,0,0,0.6))',
            }}
          />
        )}

        {[0, 1].map((i) => (
          <div
            key={i}
            className="absolute h-px pointer-events-none"
            style={{
              left: `${vals.minDepth}%`,
              width: `${Math.max(0, vals.maxDepth - vals.minDepth)}%`,
              background: 'rgba(255,255,255,0.3)',
              ...(i === 0 ? { top: 0 } : { bottom: 0 }),
            }}
          />
        ))}

        {[
          { pos: fadeLeftEdge, key: 'fadeLeft', main: false },
          { pos: vals.minDepth, key: 'minDepth', main: true },
          { pos: vals.maxDepth, key: 'maxDepth', main: true },
          { pos: fadeRightEdge, key: 'fadeRight', main: false },
        ]
          .filter(({ main }) => main || !range)
          .map(({ pos, key, main }) => (
            <div
              key={`line-${key}`}
              className="absolute inset-y-0 pointer-events-none"
              style={{
                left: `${pos}%`,
                transform: 'translateX(-50%)',
                width: main ? 2 : 1,
                background: handleColor(key, main),
                transition: activeHandle ? 'none' : 'background 0.15s',
              }}
            />
          ))}

        <div
          className="absolute inset-y-0"
          style={{
            left: `${vals.minDepth}%`,
            width: `${Math.max(0, vals.maxDepth - vals.minDepth)}%`,
            cursor: activeHandle === 'range' ? 'grabbing' : 'grab',
            zIndex: 5,
          }}
          onPointerDown={beginDrag('range')}
        />

        {!range &&
          [
            { pos: fadeLeftEdge, key: 'fadeLeft' },
            { pos: fadeRightEdge, key: 'fadeRight' },
          ].map(({ pos, key }) => (
            <div
              key={key}
              className="absolute flex items-start justify-center cursor-ew-resize"
              style={{ left: `${pos}%`, transform: 'translateX(-50%)', top: 0, height: '50%', width: 28, zIndex: 15 }}
              onPointerDown={beginDrag(key)}
            >
              <svg width="8" height="5" viewBox="0 0 8 5" style={{ marginTop: 3 }}>
                <polygon points="4,5 8,0 0,0" fill={handleColor(key, false)} />
              </svg>
            </div>
          ))}

        {[
          { pos: vals.minDepth, key: 'minDepth', lower: true, top: Boolean(range) },
          { pos: vals.maxDepth, key: 'maxDepth', lower: false, top: false },
        ].map(({ pos, key, lower, top }) => (
          <div
            key={key}
            className={`absolute flex justify-center cursor-ew-resize focus-visible:bg-accent/25 focus-visible:outline-hidden ${top ? 'items-start' : 'items-end'}`}
            role={range ? 'slider' : undefined}
            tabIndex={range ? 0 : undefined}
            aria-label={range ? `${title} ${lower ? 1 : 2}` : undefined}
            aria-valuemin={range ? format(lower ? 0 : vals.minDepth) : undefined}
            aria-valuemax={range ? format(lower ? vals.maxDepth : 100) : undefined}
            aria-valuenow={range ? format(pos) : undefined}
            style={{
              left: `${pos}%`,
              transform: 'translateX(-50%)',
              ...(top ? { top: 0 } : { bottom: 0 }),
              height: '50%',
              width: 28,
              zIndex: 20,
            }}
            onPointerDown={beginDrag(key)}
            onKeyDown={(event) => {
              if (!range) return;
              const next = {
                ArrowLeft: pos - stepPercent,
                ArrowDown: pos - stepPercent,
                ArrowRight: pos + stepPercent,
                ArrowUp: pos + stepPercent,
                Home: 0,
                End: 100,
              }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              event.stopPropagation();
              onChange(compute(key, next, { ...vals, startVal: pos }));
            }}
          >
            <svg width="10" height="6" viewBox="0 0 10 6" className={top ? 'mt-[3px] rotate-180' : 'mb-[3px]'}>
              <polygon points="5,0 10,6 0,6" fill={handleColor(key, true)} />
            </svg>
          </div>
        ))}
      </div>
      <Text as="div" variant={TextVariants.small} className="flex justify-between select-none px-1">
        <span>{range ? format(vals.minDepth) : t('editor.masks.depthRange.near')}</span>
        <span>{range ? format(vals.maxDepth) : t('editor.masks.depthRange.far')}</span>
      </Text>
    </div>
  );
}
