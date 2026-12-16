/* Contextual single-line telemetry pill: hidden when idle, populated via onFrame refs
 * (0 React re-renders). Surfaces full chip hover details, queued switches (prioritized above
 * cursor), and keyboard cell cursor without duplicating FlightBar telemetry. */
import { useEffect, useRef } from 'react';
import { stack } from '../core/stack';
import { sounds } from '../core/sounds';
import { engine } from '../core/engine';
import { view } from '../core/view';
import { onFrame } from '../app/store';

export function HoverPill() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let lastText = '';
    let lastVisible = false;
    return onFrame(() => {
      const el = ref.current;
      if (!el) return;

      let text = '';
      const h = view.hover;
      if (h) {
        const c = h.chip;
        const pl = h.plate;
        const pool = sounds.poolFor(pl);
        const snd = pool.length ? pool[c.srcPick % pool.length] : null;
        const f = snd ? pl.fragmentFor(c, snd) : null;
        const fxLabel = c.fx
          ? ` · FX ${c.fx.toUpperCase()}${c.fx === 'ratchet' || c.fx === 'stutter' ? ' ×' + c.fxN : ''}`
          : '';
        text = `${pl.name} · T${c.track} S${c.sector}${c.accent ? ' · ACCENT' : ''}${c.isBeat ? ' · BEAT' : ''} · ${snd ? snd.name : '—'}`
          + (f ? ` · ${(f.offset * 1000).toFixed(0)}MS / ${(f.dur * 1000).toFixed(0)}MS · ${f.mode.toUpperCase()} · RATE ${f.rate.toFixed(3)} · P ${Math.round(pl.probFor(c) * 100)}%` : '')
          + fxLabel;
      } else if (engine.pending.length) {
        const sw = engine.pending[0];
        const barNum = (Math.floor(sw.beat / 4) % stack.phraseBars) + 1;
        const cc = view.cursorCell;
        text = `QUEUED ${sw.label} @ BAR ${barNum}`
          + (cc ? ` · CURSOR ${cc.plate.name} T${cc.track} S${cc.sector}` : '');
      } else if (view.cursorCell) {
        const cc = view.cursorCell;
        text = `CURSOR ${cc.plate.name} · T${cc.track} S${cc.sector}`;
      }

      const visible = text.length > 0;
      if (visible !== lastVisible) {
        lastVisible = visible;
        el.hidden = !visible;
      }
      if (visible && text !== lastText) {
        lastText = text;
        el.textContent = text;
      }
    });
  }, []);

  return <div id="proto-hover" className="proto-hover" hidden ref={ref} />;
}
