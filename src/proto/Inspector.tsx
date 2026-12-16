/* Contextual 4-tab Inspector drawer (LAYER / MIX / SOUNDS / OUTPUT).
 * Registers `app.panelEl` and preserves `#panel` so `view.updateCamera` stays exact.
 * Implements WAI-ARIA roving tablist keyboard navigation (ArrowLeft/Right/Home/End). */
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { stack } from '../core/stack';
import { sounds } from '../core/sounds';
import { engine } from '../core/engine';
import { history } from '../core/history';
import { view } from '../core/view';
import { app } from '../app/controller';
import { notify } from '../app/store';
import { Seg, Slider, Toggle } from '../ui/controls';
import { Pool, FragmentMap } from '../ui/Sounds';
import {
  CUTS, FRAG, FX_TITLES, FX_TYPES, LayerSlider, OutputContent,
  pct, PHRASES, RHYTHM, SoundsContent,
} from '../ui/shared';
import { protoActions, useProtoSelector, type ProtoTab } from './protoState';
import { PlateMatrix } from './PlateMatrix';

const TABS: Array<{ id: ProtoTab; label: string }> = [
  { id: 'layer', label: 'LAYER' },
  { id: 'mix', label: 'MIX' },
  { id: 'sounds', label: 'SOUNDS' },
  { id: 'output', label: 'OUTPUT' },
];

function LayerTab() {
  const layerView = useProtoSelector((s) => s.layerView);
  const p = stack.sel;
  const nfx = p.chips.filter((c) => c.fx).length;

  return (
    <section className="proto-tab-body" id="layer-block" aria-label="Layer">
      <div className="proto-layer-head">
        <button className="ghost tiny" id="sel-prev" type="button" aria-label="Previous layer" onClick={() => app.select(stack.selected - 1)}>◀</button>
        <h2 id="sel-name">{`${p.name} · ${p.chips.length} CHIPS${nfx ? ` · ${nfx} FX` : ''}`}</h2>
        <button className="ghost tiny" id="sel-next" type="button" aria-label="Next layer" onClick={() => app.select(stack.selected + 1)}>▶</button>
      </div>
      <div className="row">
        <Toggle id="btn-hold" on={p.hold} title="Keep this plate through new phrases and regeneration (H)" onClick={() => app.toggleHold()}>{p.hold ? '● HOLD' : '○ HOLD'}</Toggle>
        <Toggle id="btn-mute" on={p.mute} title="Mute (M)" onClick={() => app.toggleMute()}>MUTE</Toggle>
        <Toggle id="btn-solo" on={p.solo} title="Solo" onClick={() => app.toggleSolo()}>SOLO</Toggle>
        <button id="btn-dir" type="button" title="Spin direction" onClick={() => app.flipDir()}>{p.dir > 0 ? 'DIR ↻' : 'DIR ↺'}</button>
        <button id="btn-regen" type="button" title="New pattern & fragments for this plate (R)" onClick={() => app.regen()}>REGEN</button>
        <button id="btn-mutate" type="button" title="New structure for this plate in the current style" onClick={() => app.drawSel()}>DRAW</button>
      </div>

      <Seg
        id="proto-layer-view-seg"
        className="proto-subseg"
        value={layerView}
        onPick={(v) => protoActions.setLayerView(v)}
        items={[
          { label: 'CONTROLS', value: 'controls' },
          { label: 'MATRIX', value: 'matrix' },
          { label: 'MAP', value: 'map' },
        ]}
      />

      {layerView === 'controls' && (
        <>
          <div className="sub-head">RHYTHM</div>
          <div id="layer-sliders" className="proto-grid-sliders">
            {RHYTHM.map((d) => <LayerSlider key={d.key} d={d} />)}
          </div>
          <div className="sub-head">FRAGMENTS</div>
          <Seg id="cut-row" items={CUTS} value={p.cut} onPick={(v) => app.setCut(v)} />
          <div id="frag-sliders" className="proto-grid-sliders">
            {FRAG.map((d) => <LayerSlider key={d.key} d={d} />)}
          </div>
          <div className="row">
            <Toggle id="btn-choke" on={p.choke} title="Each new grain cuts the previous one on this plate" onClick={() => app.toggleChoke()}>CHOKE</Toggle>
          </div>
          <div className="pool-head">SAMPLES FROM <span className="dim">(none = all)</span></div>
          <Pool />
        </>
      )}

      {layerView === 'matrix' && (
        <>
          <PlateMatrix />
          <div className="pool-head">SAMPLES FROM <span className="dim">(none = all)</span></div>
          <Pool />
        </>
      )}

      {layerView === 'map' && (
        <>
          <div className="sub-head">FRAGMENT MAP <span className="dim">— live flashing fragments</span></div>
          <FragmentMap />
          <div className="pool-head">SAMPLES FROM <span className="dim">(none = all)</span></div>
          <Pool />
        </>
      )}
    </section>
  );
}

function MixTab() {
  const set = (fn: () => void) => { fn(); notify(); };
  const onBeats = stack.plates.map((p) => p.onBeat);
  const same = onBeats.every((v) => Math.abs(v - onBeats[0]) < 1e-6);

  return (
    <section className="proto-tab-body" id="mix-block" aria-label="Mix and Spatial">
      <div className="sub-head">GLOBAL MIX &amp; PHRASE</div>
      <div id="compose-sliders">
        <Slider id="master" label="MASTER" min={0} max={1.5} step={0.01} reset={0.9} value={engine.masterLevel}
          fmt={pct} onInput={(v) => set(() => engine.setMaster(v))} />
        <Slider id="space" label="SPACE" min={0} max={1} step={0.01} reset={0.28} value={engine.spaceLevel}
          fmt={pct} onInput={(v) => set(() => engine.setSpace(v))} />
        <Slider id="fxwet" label="THROW WET" min={0} max={1} step={0.01} reset={0.5} value={engine.fxWet}
          fmt={pct} onInput={(v) => { engine.setFxWet(v); notify(); }} />
        <Slider id="evolve" label="EVOLVE" min={0} max={1} step={0.01} reset={0} value={engine.evolveAmount}
          fmt={(v) => (v === 0 ? 'OFF' : `${Math.round(v * 100)}%/BAR`)} onInput={(v) => set(() => { engine.evolveAmount = v; })} />
        <Slider id="phrase" label="PHRASE" min={0} max={3} step={1} value={stack.phraseBars}
          toSlider={(v) => PHRASES.indexOf(v)} fromSlider={(i) => PHRASES[i]} fmt={(v) => `${v} BARS`}
          onInput={(v) => { stack.phraseBars = v; notify(); }} />
        <Slider id="breaks" label="BREAKS" min={0} max={1} step={0.01} reset={0} value={stack.breaks}
          fmt={(v) => (v === 0 ? 'OFF' : pct(v))} onInput={(v) => { stack.breaks = v; notify(); }} />
        <Slider id="onbeatall" label="BEAT·ALL" min={0} max={1} step={0.01} reset={0} value={onBeats[0]} mixed={!same}
          fmt={pct} onStart={() => history.push('onbeat-all', true)} onInput={(v) => app.setOnBeatAll(v)} />
      </div>
      <div className="row">
        <button id="btn-regen-all" type="button" title="New patterns and fragments for every plate not on hold (Shift+R)" onClick={() => app.regenAll()}>REGEN ALL</button>
        <button id="btn-mutate-all" type="button" title="New structure for every plate not on hold (Shift+M)" onClick={() => app.mutateAll()}>MUTATE ALL</button>
      </div>

      <div className="sub-head">CHIP FX</div>
      <div className="row" id="fx-row">
        <Toggle id="btn-fx" on={engine.fxOn} title="All chip FX on/off" onClick={() => app.toggleFx()}>{engine.fxOn ? 'FX ON' : 'FX OFF'}</Toggle>
        {FX_TYPES.map((t) => {
          const on = stack.fxTypes.includes(t);
          return <Toggle key={t} on={on} title={FX_TITLES[t]} onClick={() => app.setFxType(t, !on)}>{t}</Toggle>;
        })}
      </div>

      <div className="sub-head">VIEW &amp; SPATIAL</div>
      <Slider id="sep" label="SPACING" min={0.3} max={2.4} step={0.01} reset={1.25} value={view.sepTarget}
        fmt={pct} onInput={(v) => set(() => { view.sepTarget = v; })} />
      <Slider id="mix-extrude" label="EXTRUSION" min={0} max={1} step={0.01} reset={0} value={view.extrudeTarget}
        fmt={(v) => (v === 0 ? 'FLAT' : pct(v))} onInput={(v) => app.setExtrude(v)} />
      <Seg
        id="extrude-shape-row"
        value={view.extrudeShape}
        onPick={(v) => app.setExtrudeShape(v)}
        items={[
          { label: 'BELT', value: 'belt', title: 'Organic 3D asteroid belt scatter' },
          { label: 'HELIX', value: 'helix', title: 'Spiral corkscrew along sector order' },
          { label: 'STRATA', value: 'strata', title: 'Telescoping track rings' },
        ]}
      />
      <div className="row">
        <button id="btn-mode" type="button" title="Toggle ORBIT / SPLIT (S)" onClick={() => app.toggleMode()}>{view.mode === 'ORBIT' ? 'SPLIT' : 'ORBIT'}</button>
        <Toggle id="btn-orbit" on={view.autoOrbit} title="Auto-orbit the camera (O)" onClick={() => app.toggleOrbit()}>AUTO-ORBIT</Toggle>
        <Toggle id="btn-ear" on={engine.earMode === 'camera'} title="Where you listen from" onClick={() => app.toggleEar()}>EAR: {engine.earMode.toUpperCase()}</Toggle>
        <button id="btn-pan" type="button" title="Spatialisation model" onClick={() => app.togglePan()}>PAN: {engine.panModel === 'HRTF' ? 'HRTF' : 'EQUAL'}</button>
      </div>

      <div className="sub-head">INPUT</div>
      <div className="row">
        <Toggle id="btn-shortcuts" on={app.shortcuts} title="Turn single-letter shortcuts off (they then work only while the stack has focus)" onClick={() => app.toggleShortcuts()}>
          {`SINGLE-KEY SHORTCUTS: ${app.shortcuts ? 'ON' : 'OFF'}`}
        </Toggle>
      </div>
    </section>
  );
}

function SoundsTab() {
  const list = sounds.list;
  return (
    <section className="proto-tab-body" aria-label="Sounds">
      <div className="proto-section-head">
        <span className="sub-head">SOUNDS</span>
        <span className="dim" id="snd-count">{`${list.length} · ${list.filter((s) => !s.builtin).length} YOURS`}</span>
      </div>
      <SoundsContent />
    </section>
  );
}

function OutputTab() {
  return (
    <section className="proto-tab-body" id="output-block" aria-busy={app.exportBusy ? 'true' : undefined} aria-label="Output and Project">
      <div className="sub-head">EXPORT</div>
      <OutputContent />
    </section>
  );
}

export function Inspector() {
  const tab = useProtoSelector((s) => s.tab);
  const ref = useRef<HTMLElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    app.panelEl = ref.current;
    return () => { app.panelEl = null; };
  }, []);

  const onTabListKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === tab);
    if (idx < 0) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    e.stopPropagation();
    protoActions.setTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <aside id="panel" className="proto-inspector" aria-label="Inspector" ref={ref} inert={app.panelHidden}>
      <div className="proto-tabs-bar">
        <div
          className="proto-tabs"
          role="tablist"
          aria-label="Inspector sections"
          onKeyDown={onTabListKeyDown}
        >
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => { tabRefs.current[i] = el; }}
              type="button"
              role="tab"
              id={`proto-tab-${t.id}`}
              aria-selected={tab === t.id ? 'true' : 'false'}
              aria-controls="proto-inspector-panel"
              tabIndex={tab === t.id ? 0 : -1}
              className={'proto-tab' + (tab === t.id ? ' on' : '')}
              onClick={() => protoActions.setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="proto-tab-close"
          aria-label="Close inspector"
          title="Close inspector (I / P)"
          onClick={() => app.setPanelHidden(true)}
        >
          ✕
        </button>
      </div>
      <div
        id="proto-inspector-panel"
        className="proto-inspector-scroll"
        role="tabpanel"
        aria-labelledby={`proto-tab-${tab}`}
      >
        {tab === 'layer' && <LayerTab />}
        {tab === 'mix' && <MixTab />}
        {tab === 'sounds' && <SoundsTab />}
        {tab === 'output' && <OutputTab />}
      </div>
    </aside>
  );
}
