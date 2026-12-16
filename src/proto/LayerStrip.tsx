/* Compact bottom-left interactive plate strip:
 * 14 persistent interactive controls (7 mute/solo buttons + 7 plate pills).
 * Disambiguated gestures: click selects, re-click opens LAYER inspector, drag > 4 px scrubs plate.level.
 * Live 60 fps meters & peak holds mutate compositor-only transforms via onFrame (0 React re-renders). */
import { useEffect, useRef } from 'react';
import { stack } from '../core/stack';
import { clamp } from '../core/util';
import { app } from '../app/controller';
import { notify, onFrame } from '../app/store';
import { muteButtonA11y } from '../ui/shared';
import { protoActions } from './protoState';

interface MeterRef {
  track: HTMLElement | null;
  bar: HTMLElement | null;
  peak: HTMLElement | null;
  val: HTMLElement | null;
  barW: number;
  hold: number;
  lastBar: number;
  lastPeak: number;
  lastVal: string;
}

interface DragState {
  index: number;
  id: number;
  el: HTMLButtonElement;
  x: number;
  y: number;
  startLevel: number;
  moved: boolean;
}

export function LayerStrip() {
  const meters = useRef<MeterRef[]>([]);
  const drag = useRef<DragState | null>(null);
  const suppressClick = useRef<number | null>(null);

  useEffect(() => {
    const cancel = () => {
      const d = drag.current;
      if (!d) return;
      d.el.classList.remove('dragging');
      drag.current = null;
    };
    const onVis = () => { if (document.hidden) cancel(); };
    const onResize = () => {
      meters.current.forEach((m) => {
        if (m) {
          m.barW = 0;
          m.lastPeak = -1;
        }
      });
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVis);
    const stopFrame = onFrame(() => {
      stack.plates.forEach((pl, i) => {
        const m = meters.current[i];
        if (!m || !m.bar || !m.peak || !m.val) return;
        const v = pl.meter;
        m.hold = Math.max(v, m.hold - 0.004);
        const qBar = Math.round(v * 200);
        if (m.lastBar !== qBar) {
          m.lastBar = qBar;
          m.bar.style.transform = `scaleX(${(qBar / 200).toFixed(3)})`;
        }
        const qPeak = Math.round(m.hold * 200);
        if (m.lastPeak !== qPeak) {
          m.lastPeak = qPeak;
          if (!m.barW) m.barW = m.track?.clientWidth || 62;
          const px = (qPeak / 200) * Math.max(0, m.barW - 1);
          m.peak.style.transform = `translateX(${px.toFixed(1)}px)`;
        }
        const txt = (v * 99.9).toFixed(1).padStart(4, '0');
        if (m.lastVal !== txt) {
          m.lastVal = txt;
          m.val.textContent = txt;
        }
      });
    });
    return () => {
      cancel();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVis);
      stopFrame();
    };
  }, []);

  const anySolo = stack.anySolo();

  return (
    <nav id="proto-layers" className="proto-layers" aria-label="Layer stack">
      {stack.plates.map((p, i) => {
        const m = (meters.current[i] = meters.current[i] || {
          track: null, bar: null, peak: null, val: null, barW: 0, hold: 0, lastBar: -1, lastPeak: -1, lastVal: '00.0',
        });
        const selected = i === stack.selected;
        const muted = !p.audible(anySolo);
        const lvlPct = Math.round(p.level * 100);
        const mA11y = muteButtonA11y(p);
        return (
          <div className="proto-layer-row" key={p.index}>
            <button
              type="button"
              className={'mbtn' + (p.mute ? ' on' : '') + (p.solo ? ' solo' : '')}
              aria-pressed={mA11y.pressed}
              title={mA11y.title}
              aria-label={mA11y.label}
              onClick={(e) => app.meterMute(i, e.shiftKey)}
            >
              {p.solo ? 'S' : 'M'}
            </button>
            <button
              type="button"
              className={'proto-plate-pill' + (selected ? ' sel' : '') + (muted ? ' muted' : '')}
              aria-current={selected ? 'true' : undefined}
              aria-label={`${p.name}, level ${lvlPct}%${muted ? ', muted' : ''}${p.hold ? ', held' : ''}`}
              title={`${p.name} · click: select · re-click: inspect · drag: level (${lvlPct}%)`}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                suppressClick.current = null;
                drag.current = {
                  index: i,
                  id: e.pointerId,
                  el: e.currentTarget,
                  x: e.clientX,
                  y: e.clientY,
                  startLevel: p.level,
                  moved: false,
                };
                try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d || d.index !== i || d.id !== e.pointerId) return;
                const dx = e.clientX - d.x;
                const dy = e.clientY - d.y;
                if (!d.moved && Math.hypot(dx, dy) > 4) {
                  d.moved = true;
                  d.el.classList.add('dragging');
                  app.select(i);
                  app.startLayerGesture('level');
                }
                if (d.moved) {
                  const next = clamp(Math.round((d.startLevel + (dx - dy) * 0.004) * 100) / 100, 0, 1.2);
                  if (p.level !== next) {
                    p.level = next;
                    notify();
                  }
                }
              }}
              onPointerUp={(e) => {
                const d = drag.current;
                if (!d || d.index !== i || d.id !== e.pointerId) return;
                if (d.moved) suppressClick.current = i;
                d.el.classList.remove('dragging');
                drag.current = null;
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                } catch { /* ignore */ }
              }}
              onPointerCancel={(e) => {
                const d = drag.current;
                if (d && d.index === i && d.id === e.pointerId) {
                  d.el.classList.remove('dragging');
                  drag.current = null;
                }
              }}
              onLostPointerCapture={(e) => {
                const d = drag.current;
                if (d && d.index === i && d.id === e.pointerId) {
                  d.el.classList.remove('dragging');
                  drag.current = null;
                }
              }}
              onClick={() => {
                if (suppressClick.current === i) {
                  suppressClick.current = null;
                  return;
                }
                if (stack.selected !== i) {
                  app.select(i);
                } else {
                  protoActions.setTab('layer');
                  app.setPanelHidden(false);
                }
              }}
            >
              <span className="pill-name">{p.name}</span>
              <span className="pill-badges" aria-hidden="true">
                {p.hold ? <span className="badge">H</span> : null}
                {p.solo ? <span className="badge solo">S</span> : null}
              </span>
              <span className="bar" aria-hidden="true" ref={(el) => { m.track = el; }}>
                <i ref={(el) => { m.bar = el; }}></i>
                <s ref={(el) => { m.peak = el; }}></s>
              </span>
              <span className="v" aria-hidden="true" ref={(el) => { m.val = el; }}>00.0</span>
            </button>
          </div>
        );
      })}
    </nav>
  );
}
