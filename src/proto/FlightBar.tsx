/* Contextual flight cockpit bar: mounted only when `flight.on === true`.
 * Surfaces flight controls, pointer-captured thrust holds, live NEAR/FLAM readout (via onFrame),
 * and inline flight sliders without opening or scrolling a sidebar. */
import { useEffect, useRef } from 'react';
import { flight } from '../core/flight';
import { view } from '../core/view';
import { clamp, signed } from '../core/util';
import { app } from '../app/controller';
import { notify, onFrame } from '../app/store';
import { Slider, Toggle } from '../ui/controls';
import { autopilotLabel, HoldButton, pct } from '../ui/shared';

export function FlightBar() {
  const readoutRef = useRef<HTMLSpanElement>(null);
  const stepEls = useRef<Array<HTMLDivElement | null>>([]);
  const fillEls = useRef<Array<HTMLElement | null>>([]);

  useEffect(() => {
    let last = '';
    let lastStep = -1;
    return onFrame(() => {
      const el = readoutRef.current;
      if (flight.seqOn && flight.seqSteps.length) {
        const cur = flight.seqCur;
        const idx = cur ? cur.index : 0;
        const prog = cur ? cur.progress : 0;
        for (let i = 0; i < flight.seqSteps.length; i++) {
          const stepEl = stepEls.current[i];
          const fillEl = fillEls.current[i];
          if (stepEl && idx !== lastStep) stepEl.classList.toggle('active', i === idx);
          if (fillEl) {
            const p = i === idx ? prog : 0;
            fillEl.style.transform = `scaleX(${p.toFixed(3)})`;
          }
        }
        lastStep = idx;
      } else if (lastStep !== -1) {
        lastStep = -1;
      }
      if (!el) return;
      const n = flight.near;
      const belt = view.beltHalf() > 0;
      const fieldTag = !n?.inside ? '' : belt ? ` · IN BELT ${n.inSlice}/${n.totalChips}` : ' · IN FIELD';
      const base = n
        ? `NEAR ${n.plate.name} · ΔX ${signed(n.dx, 2)}${fieldTag} · FLAM ${signed(n.flamMs, 1)} MS (${signed(n.steps, 2)} STEP)`
        : `OPEN SPACE · SPD ${flight.speed().toFixed(2)} U/S`;
      let seqPrefix = '';
      if (flight.seqOn && flight.seqSteps.length && flight.seqCur) {
        const cur = flight.seqCur;
        const step = flight.seqSteps[cur.index];
        const warp = flight.paused() ? 'PAUSED' : cur.gliding ? 'GLIDE' : flight.seqTransition.toUpperCase();
        seqPrefix = `SEQ ${cur.index + 1}/${flight.seqSteps.length} · ${step ? step.beats : 0}B · ${warp} · `;
      }
      const next = seqPrefix + base;
      if (next !== last) {
        last = next;
        el.textContent = next;
      }
    });
  }, []);

  const set = (fn: () => void) => { fn(); notify(); };
  const showGlide = flight.seqOn && flight.seqTransition === 'glide';

  return (
    <section id="proto-flight" className="proto-flight" aria-label="Flight controls">
      <div className="proto-flight-top">
        <div className="proto-flight-btns">
          <Toggle id="btn-fly" className="primary" on={flight.on} title="Land (F / Esc)" onClick={() => app.toggleFlight()}>
            ✈ LAND
          </Toggle>
          <Toggle id="dock-auto" on={flight.autopilot} title="Autopilot / manual (C)" onClick={() => app.toggleAutopilot()}>
            {autopilotLabel()}
          </Toggle>
          <Toggle id="btn-sensor-chance" on={flight.useChance} title="Sensor hits: every chip or plate CHANCE" onClick={() => app.toggleSensorChance()}>
            {flight.useChance ? 'PASS: CHANCE' : 'PASS: ALL'}
          </Toggle>
          <button id="btn-flight-restart" type="button" title="Restart flight path at first plate" onClick={() => app.restartFlightPath()}>
            ↺ RESTART
          </button>
          <button id="btn-flight-teleport" type="button" title="Teleport to a random spot in the belt (T)" onClick={() => app.teleportFlight()}>
            ⌖ TELEPORT
          </button>
          <Toggle id="btn-flight-seq" on={flight.seqOn} title="Toggle generative teleport sequencer (J)" onClick={() => app.toggleFlightSeq()}>
            {flight.seqOn && flight.paused() ? '◈ SEQ ❚❚' : '◈ SEQ'}
          </Toggle>
          {flight.seqOn && (
            <>
              <Toggle
                id="btn-seq-transition"
                on={flight.seqTransition === 'glide'}
                title="Teleport transition: direct JUMP or animated GLIDE (G)"
                onClick={() => app.toggleSeqTransition()}
              >
                {flight.seqTransition === 'glide' ? 'WARP: GLIDE' : 'WARP: JUMP'}
              </Toggle>
              <button
                id="btn-seq-reroll"
                type="button"
                title="Generate a new random teleport sequence (⇧J)"
                onClick={() => app.rerollFlightSeq()}
              >
                ↻ NEW SEQ
              </button>
            </>
          )}
          <button
            id="btn-extrude-shape"
            type="button"
            className={view.extrudeTarget > 0 ? 'on' : undefined}
            title="Cycle 3D belt shape: BELT / HELIX / STRATA (⇧B)"
            onClick={() => app.cycleExtrudeShape()}
          >
            {`SHAPE: ${view.extrudeShape.toUpperCase()}`}
          </button>
          <HoldButton id="dock-fwd" k="w" title="Hold: thrust forward (W)">▲ THRUST</HoldButton>
          <HoldButton id="dock-back" k="s" title="Hold: reverse (S)">▼ REV</HoldButton>
          <HoldButton id="dock-brake" k="x" title="Hold: brake (X)">■ BRAKE</HoldButton>
        </div>
        <span id="proto-flight-readout" className="proto-flight-readout" ref={readoutRef}>OPEN SPACE</span>
      </div>
      {flight.seqOn && flight.seqSteps.length > 0 && (
        <div className="proto-seq-strip" aria-hidden="true">
          {flight.seqSteps.map((s, i) => (
            <div
              key={`${flight.seqSeed}-${i}`}
              ref={(el) => { stepEls.current[i] = el; }}
              className={'proto-seq-step' + (flight.seqCur?.index === i ? ' active' : '')}
              style={{ flexGrow: s.beats }}
            >
              <i ref={(el) => { fillEls.current[i] = el; }} />
              <span>{`L${s.plate} · ${s.beats}B`}</span>
            </div>
          ))}
        </div>
      )}
      <div className={'proto-flight-sliders' + (showGlide ? ' has-glide' : '')}>
        <Slider
          id="sensorr" label="SENSOR" min={0.06} max={0.8} step={0.01} reset={0.38} value={flight.R}
          fmt={(v) => `${v.toFixed(2)} U`} onInput={(v) => set(() => { flight.R = v; })}
        />
        <Slider
          id="sensorgain" label="SENSOR LVL" min={0} max={1.5} step={0.01} reset={1} value={flight.sensorGain}
          fmt={pct} onInput={(v) => set(() => { flight.sensorGain = v; })}
        />
        <Slider
          id="headmix" label="HEADS MIX" min={0} max={1} step={0.01} reset={0.3} value={flight.headMix}
          fmt={(v) => (v === 0 ? 'SENSOR' : pct(v))} onInput={(v) => set(() => { flight.headMix = v; })}
        />
        <Slider
          id="falloff" label="PROXIMITY" min={Math.log(0.15)} max={Math.log(3)} step={0.01} reset={0.32} value={flight.falloff}
          toSlider={(v) => Math.log(v)} fromSlider={(s) => Math.round(Math.exp(s) * 100) / 100}
          fmt={(v) => (v < 0.35 ? `TIGHT ${v.toFixed(2)}` : v > 1.5 ? `WIDE ${v.toFixed(2)}` : `${v.toFixed(2)} U`)}
          onInput={(v) => set(() => { flight.falloff = v; })}
        />
        <Slider
          id="thrust" label="SPEED" min={0} max={1} step={0.001} reset={1} value={flight.thrust}
          toSlider={(v) => Math.log(v / 0.05) / Math.log(60)}
          fromSlider={(s) => clamp(Math.round(0.05 * Math.pow(60, s) * 100) / 100, 0.05, 3)}
          fmt={(v) => `×${v.toFixed(2)}`} onInput={(v) => set(() => flight.setThrust(v))}
        />
        {showGlide && (
          <Slider
            id="seqglide" label="GLIDE" min={0.1} max={1} step={0.05} reset={0.4} value={flight.seqGlide}
            fmt={pct} onInput={(v) => set(() => flight.setSeqGlide(v))}
          />
        )}
        <Slider
          id="extrude" label="BELT" min={0} max={1} step={0.01} reset={0} value={view.extrudeTarget}
          fmt={(v) => (v === 0 ? 'FLAT' : pct(v))} onInput={(v) => app.setExtrude(v)}
        />
      </div>
    </section>
  );
}
