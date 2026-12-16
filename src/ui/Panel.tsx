/* The side panel: transport, flight, compose, layer, sounds, output, handling. */
import { useEffect, useRef } from 'react';
import { stack } from '../core/stack';
import { sounds } from '../core/sounds';
import { engine } from '../core/engine';
import { history } from '../core/history';
import { flight } from '../core/flight';
import { view } from '../core/view';
import { app } from '../app/controller';
import { notify, useRevision } from '../app/store';
import { Seg, Slider, Toggle, usePressable } from './controls';
import { Pool, FragmentMap } from './Sounds';
import {
  autopilotLabel, CUTS, FRAG, FX_TITLES, FX_TYPES, KeepSlot, LayerSlider,
  OutputContent, pct, PHRASES, RHYTHM, SoundsContent,
} from './shared';

export function Panel() {
  useRevision();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    app.panelEl = ref.current;
    return () => { app.panelEl = null; };
  }, []);
  return (
    // a hidden panel leaves the tab order
    <aside id="panel" aria-label="Controls" ref={ref} inert={app.panelHidden}>
      <Transport />
      <Flight />
      <Compose />
      <Layer />
      <SoundsBlock />
      <Output />
      <Handling />
    </aside>
  );
}

function Transport() {
  const set = (fn: () => void) => { fn(); notify(); };
  return (
    <section className="block">
      <header><h2>TRANSPORT</h2></header>
      <div className="row">
        <Toggle id="btn-play" className="primary" on={engine.playing} onClick={() => app.togglePlay()}>{engine.playing ? '■ STOP' : '▶ PLAY'}</Toggle>
        <button id="btn-mode" title="Toggle ORBIT / SPLIT (S)" onClick={() => app.toggleMode()}>{view.mode === 'ORBIT' ? 'SPLIT' : 'ORBIT'}</button>
        <Toggle id="btn-orbit" on={view.autoOrbit} title="Auto-orbit the camera (O)" onClick={() => app.toggleOrbit()}>AUTO-ORBIT</Toggle>
      </div>
      <div id="transport-sliders">
        <Slider id="bpm" label="TEMPO" min={40} max={200} step={1} reset={112} value={engine.bpm}
          fmt={(v) => `${Math.round(v)} BPM`} onInput={(v) => set(() => engine.setBpm(v))} />
        <Slider id="master" label="MASTER" min={0} max={1.5} step={0.01} reset={0.9} value={engine.masterLevel}
          fmt={pct} onInput={(v) => set(() => engine.setMaster(v))} />
        <Slider id="space" label="SPACE" min={0} max={1} step={0.01} reset={0.28} value={engine.spaceLevel}
          fmt={pct} onInput={(v) => set(() => engine.setSpace(v))} />
        <Slider id="sep" label="SPACING" min={0.3} max={2.4} step={0.01} reset={1.25} value={view.sepTarget}
          fmt={pct} onInput={(v) => set(() => { view.sepTarget = v; })} />
        <Slider id="evolve" label="EVOLVE" min={0} max={1} step={0.01} reset={0} value={engine.evolveAmount}
          fmt={(v) => (v === 0 ? 'OFF' : `${Math.round(v * 100)}%/BAR`)} onInput={(v) => set(() => { engine.evolveAmount = v; })} />
      </div>
      <p className="hint">SPACING moves the discs in both the view and spatial audio: depth is distance from the listener. It also changes flight distances. Use the layer meters to select overlapping discs.</p>
      <div className="row">
        <Toggle id="btn-ear" on={engine.earMode === 'camera'} title="Where you listen from" onClick={() => app.toggleEar()}>EAR: {engine.earMode.toUpperCase()}</Toggle>
        <button id="btn-pan" title="Spatialisation model" onClick={() => app.togglePan()}>PAN: {engine.panModel === 'HRTF' ? 'HRTF' : 'EQUAL'}</button>
      </div>
    </section>
  );
}

function Flight() {
  const set = (fn: () => void) => { fn(); notify(); };
  return (
    <section className="block" id="flight-block">
      <header><h2>FLIGHT</h2> <span className="dim" id="flight-readout"></span></header>
      <div className="row">
        <Toggle id="btn-fly" className="primary" on={flight.on} title="Fly through the plates (F) — your position becomes a read head" onClick={() => app.toggleFlight()}>{flight.on ? '✈ LAND' : '✈ FLY'}</Toggle>
        <Toggle id="btn-autopilot" on={flight.autopilot} title="Cruise the field on a fixed path (C)" onClick={() => app.toggleAutopilot()}>{autopilotLabel()}</Toggle>
        <Toggle id="btn-sensor-chance" on={flight.useChance} title="Sensor hits: every chip you pass, or roll each plate's CHANCE" onClick={() => app.toggleSensorChance()}>{flight.useChance ? 'PASS: CHANCE' : 'PASS: ALL'}</Toggle>
        <button id="btn-flight-restart" title="Start the flight path again at the first plate (take-off otherwise resumes where you landed)" onClick={() => app.restartFlightPath()}>↺ RESTART PATH</button>
      </div>
      <div id="flight-sliders">
        <Slider id="sensorr" label="SENSOR" min={0.06} max={0.8} step={0.01} reset={0.38} value={flight.R}
          fmt={(v) => `${v.toFixed(2)} U`} onInput={(v) => set(() => { flight.R = v; })} />
        <Slider id="sensorgain" label="SENSOR LVL" min={0} max={1.5} step={0.01} reset={1} value={flight.sensorGain}
          fmt={pct} onInput={(v) => set(() => { flight.sensorGain = v; })} />
        <Slider id="headmix" label="HEADS MIX" min={0} max={1} step={0.01} reset={0.3} value={flight.headMix}
          fmt={(v) => (v === 0 ? 'SENSOR ONLY' : pct(v))} onInput={(v) => set(() => { flight.headMix = v; })} />
        {/* log scale for the slider position */}
        <Slider id="falloff" label="PROXIMITY" min={Math.log(0.15)} max={Math.log(3)} step={0.01} reset={0.32} value={flight.falloff}
          toSlider={(v) => Math.log(v)} fromSlider={(s) => Math.round(Math.exp(s) * 100) / 100}
          fmt={(v) => (v < 0.35 ? `TIGHT ${v.toFixed(2)} U` : v > 1.5 ? `WIDE ${v.toFixed(2)} U` : `${v.toFixed(2)} U`)}
          onInput={(v) => set(() => { flight.falloff = v; })} />
        <Slider id="thrust" label="SPEED" min={0.25} max={3} step={0.05} reset={1} value={flight.thrust}
          fmt={(v) => `×${v.toFixed(2)}`} onInput={(v) => set(() => flight.setThrust(v))} />
      </div>
      <p className="hint">W/S thrust · A/D strafe · Q/E down/up · ⇧ boost · X brake · drag to look · wheel = sensor size · C autopilot · Esc lands · with the stack focused, arrows look around. PROXIMITY sets how fast plates fade with distance from the ship. Chips that pass within the sensor sound; each sounds again Δθ/ω after the plate's head — fly toward the head to tighten the flam.</p>
    </section>
  );
}

function Compose() {
  const phrase = usePressable((e) => (e.shiftKey ? app.queuePhrase() : app.newPhrase()), () => app.queuePhrase());
  const onBeats = stack.plates.map((p) => p.onBeat);
  const same = onBeats.every((v) => Math.abs(v - onBeats[0]) < 1e-6);
  return (
    <section className="block">
      <header><h2>COMPOSE</h2> <span className="dim" id="pos-readout"></span></header>
      <div className="row">
        <button id="btn-new-phrase" className={'primary' + (engine.pendingOf('phrase') ? ' queued' : '')} {...phrase}
          title="Draw a new phrase for every plate not on hold (N). Shift-click or hold: at the next phrase line.">NEW PHRASE</button>
      </div>
      {/* style picker as buttons: a focused <select> would swallow every shortcut key (type-ahead) */}
      <Seg id="style-row" className="styles" title="Direction of the next draw" value={stack.style}
        items={stack.STYLE_NAMES.map((n) => ({ label: n, value: n }))} onPick={(v) => app.setStyle(v)} />
      <div className="row keeps" id="keep-row">
        <button id="btn-keep" title="Keep the phrase you hear in the next free slot (K)" onClick={() => app.keep()}>KEEP</button>
        {app.slots.map((_, i) => <KeepSlot key={i} i={i} />)}
      </div>
      <p className="hint">slot: click / Enter = switch at the next bar · shift-click, Shift+Enter or hold = next phrase · × or Delete releases</p>
      <div id="compose-sliders">
        <Slider id="phrase" label="PHRASE" min={0} max={3} step={1} value={stack.phraseBars}
          toSlider={(v) => PHRASES.indexOf(v)} fromSlider={(i) => PHRASES[i]} fmt={(v) => `${v} BARS`}
          onInput={(v) => { stack.phraseBars = v; notify(); }} />
        <Slider id="breaks" label="BREAKS" min={0} max={1} step={0.01} reset={0} value={stack.breaks}
          fmt={(v) => (v === 0 ? 'OFF' : pct(v))} onInput={(v) => { stack.breaks = v; notify(); }} />
        <Slider id="onbeatall" label="BEAT·ALL" min={0} max={1} step={0.01} reset={0} value={onBeats[0]} mixed={!same}
          fmt={pct} onStart={() => history.push('onbeat-all', true)} onInput={(v) => app.setOnBeatAll(v)} />
        <Slider id="fxwet" label="THROW WET" min={0} max={1} step={0.01} reset={0.5} value={engine.fxWet}
          fmt={pct} onInput={(v) => { engine.setFxWet(v); notify(); }} />
      </div>
      <p className="hint">Tagged THROW is pre-fader: plate LEVEL controls dry sound and ordinary SPACE, not the tagged delay. THROW WET controls those echoes even at LEVEL 0.</p>
      <div className="row">
        <button id="btn-undo" title="Undo (⌘/Ctrl-Z)" disabled={!history.past.length} onClick={() => app.undo()}>
          {`↶ UNDO${history.past.length ? ' ' + history.past.length : ''}`}
        </button>
        <button id="btn-redo" title="Redo (⇧⌘/Ctrl-Z)" disabled={!history.future.length} onClick={() => app.redo()}>↷ REDO</button>
        <button id="btn-regen-all" title="New patterns and fragments for every plate not on hold (Shift+R)" onClick={() => app.regenAll()}>REGEN ALL</button>
      </div>
      <div className="sub-head">CHIP FX</div>
      <div className="row" id="fx-row">
        <Toggle id="btn-fx" on={engine.fxOn} title="All chip FX on/off" onClick={() => app.toggleFx()}>{engine.fxOn ? 'FX ON' : 'FX OFF'}</Toggle>
        {FX_TYPES.map((t) => {
          const on = stack.fxTypes.includes(t);
          return <Toggle key={t} on={on} title={FX_TITLES[t]} onClick={() => app.setFxType(t, !on)}>{t}</Toggle>;
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- layer
function Layer() {
  const p = stack.sel;
  const nfx = p.chips.filter((c) => c.fx).length;
  return (
    <section className="block" id="layer-block">
      <header>
        <button className="ghost tiny" id="sel-prev" aria-label="Previous layer" onClick={() => app.select(stack.selected - 1)}>◀</button>
        <h2 id="sel-name">{`${p.name} · ${p.chips.length} CHIPS${nfx ? ` · ${nfx} FX` : ''}`}</h2>
        <button className="ghost tiny" id="sel-next" aria-label="Next layer" onClick={() => app.select(stack.selected + 1)}>▶</button>
      </header>
      <div className="row">
        <Toggle id="btn-hold" on={p.hold} title="Keep this plate through new phrases and regeneration (H)" onClick={() => app.toggleHold()}>{p.hold ? '● HOLD' : '○ HOLD'}</Toggle>
        <Toggle id="btn-mute" on={p.mute} title="Mute (M)" onClick={() => app.toggleMute()}>MUTE</Toggle>
        <Toggle id="btn-solo" on={p.solo} title="Solo" onClick={() => app.toggleSolo()}>SOLO</Toggle>
        <button id="btn-dir" title="Spin direction" onClick={() => app.flipDir()}>{p.dir > 0 ? 'DIR ↻' : 'DIR ↺'}</button>
        <button id="btn-regen" title="New pattern & fragments for this plate (R)" onClick={() => app.regen()}>REGEN</button>
        <button id="btn-mutate" title="New structure for this plate in the current style" onClick={() => app.drawSel()}>DRAW</button>
      </div>
      <div className="sub-head">RHYTHM</div>
      <div id="layer-sliders">{RHYTHM.map((d) => <LayerSlider key={d.key} d={d} />)}</div>
      <div className="sub-head">FRAGMENTS</div>
      <Seg id="cut-row" items={CUTS} value={p.cut} onPick={(v) => app.setCut(v)} />
      <div id="frag-sliders">{FRAG.map((d) => <LayerSlider key={d.key} d={d} />)}</div>
      <div className="row"><Toggle id="btn-choke" on={p.choke} title="Each new grain cuts the previous one on this plate" onClick={() => app.toggleChoke()}>CHOKE</Toggle></div>
      <div className="sub-head">MAP <span className="dim">— every chip's fragment, flashing as it plays</span></div>
      <FragmentMap />
      <div className="pool-head">SAMPLES FROM <span className="dim">(none selected = all)</span></div>
      <Pool />
    </section>
  );
}

function SoundsBlock() {
  const list = sounds.list;
  return (
    <section className="block">
      <header><h2>SOUNDS</h2> <span className="dim" id="snd-count">{`${list.length} · ${list.filter((s) => !s.builtin).length} YOURS`}</span></header>
      <SoundsContent />
    </section>
  );
}

function Output() {
  return (
    <section className="block" id="output-block" aria-busy={app.exportBusy ? 'true' : undefined}>
      <header><h2>OUTPUT</h2></header>
      <OutputContent />
    </section>
  );
}

function Handling() {
  return (
    <section className="block help">
      <header><h2>HANDLING</h2></header>
      <p>Drag to orbit · wheel to zoom · click a plate to select · <b>shift-click</b> a cell to add/remove a chip · <b>alt-click</b> a chip to cycle its FX · hover a chip to inspect its fragment.</p>
      <p>Keyboard: <b>Tab</b> to the stack, then <b>arrows</b> move a cell cursor (<b>PgUp/PgDn</b> change plate), <b>Enter</b> adds/removes a chip, <b>⇧Enter</b> cycles its FX, <b>[ ]</b> orbit, <b>− =</b> zoom, <b>0</b> resets the view.</p>
      <p>Keys: <b>F</b> fly · <b>space</b> play · <b>N</b> new phrase (<b>⇧N</b> at phrase end) · <b>K</b> keep · <b>⌘Z</b> undo · <b>H</b> hold · <b>S</b> split · <b>O</b> orbit · <b>R</b> regen (<b>⇧R</b> all) · <b>M</b> mute (<b>⇧M</b> mutate all) · <b>1–7</b> select · <b>P</b> panel</p>
      <div className="row"><Toggle id="btn-shortcuts" on={app.shortcuts} title="Turn single-letter shortcuts off (they then work only while the stack has focus)" onClick={() => app.toggleShortcuts()}>{`SINGLE-KEY SHORTCUTS: ${app.shortcuts ? 'ON' : 'OFF'}`}</Toggle></div>
    </section>
  );
}
