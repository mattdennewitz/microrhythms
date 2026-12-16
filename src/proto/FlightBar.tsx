/* Contextual flight cockpit bar: mounted only when `flight.on === true`.
 * Surfaces flight controls, pointer-captured thrust holds, live NEAR/FLAM readout (via onFrame),
 * and inline flight sliders without opening or scrolling a sidebar. */
import { useEffect, useRef } from 'react';
import { flight } from '../core/flight';
import { view } from '../core/view';
import { signed } from '../core/util';
import { app } from '../app/controller';
import { notify, onFrame } from '../app/store';
import { Slider, Toggle } from '../ui/controls';
import { autopilotLabel, HoldButton, pct } from '../ui/shared';

export function FlightBar() {
  const readoutRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let last = '';
    return onFrame(() => {
      const el = readoutRef.current;
      if (!el) return;
      const n = flight.near;
      const belt = view.beltHalf() > 0;
      const fieldTag = !n?.inside ? '' : belt ? ` · IN BELT ${n.inSlice}/${n.totalChips}` : ' · IN FIELD';
      const next = n
        ? `NEAR ${n.plate.name} · ΔX ${signed(n.dx, 2)}${fieldTag} · FLAM ${signed(n.flamMs, 1)} MS (${signed(n.steps, 2)} STEP)`
        : `OPEN SPACE · SPD ${flight.speed().toFixed(2)} U/S`;
      if (next !== last) {
        last = next;
        el.textContent = next;
      }
    });
  }, []);

  const set = (fn: () => void) => { fn(); notify(); };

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
      <div className="proto-flight-sliders">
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
          id="thrust" label="SPEED" min={0.25} max={3} step={0.05} reset={1} value={flight.thrust}
          fmt={(v) => `×${v.toFixed(2)}`} onInput={(v) => set(() => flight.setThrust(v))}
        />
        <Slider
          id="extrude" label="BELT" min={0} max={1} step={0.01} reset={0} value={view.extrudeTarget}
          fmt={(v) => (v === 0 ? 'FLAT' : pct(v))} onInput={(v) => app.setExtrude(v)}
        />
      </div>
    </section>
  );
}
