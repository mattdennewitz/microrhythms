/* Shared UI constants, controls, section contents, and stage input handlers
 * reused by both Classic (src/ui/*) and Prototype (src/proto/*) interfaces. */
import { useEffect, useRef, useState } from 'react';
import { stack, type Plate } from '../core/stack';
import { sounds } from '../core/sounds';
import { engine } from '../core/engine';
import { history } from '../core/history';
import { exporter } from '../core/exporter';
import { flight } from '../core/flight';
import { view } from '../core/view';
import { clamp, signed } from '../core/util';
import type { FxType, PlateCut } from '../core/types';
import { app } from '../app/controller';
import { notify } from '../app/store';
import { Seg, Slider, Toggle, usePressable } from './controls';
import { SoundList } from './Sounds';

export const pct = (v: number) => `${Math.round(v * 100)}%`;

export function nearestIndex(arr: number[], v: number): number {
  let bi = 0, bd = Infinity;
  arr.forEach((x, i) => { const d = Math.abs(x - v); if (d < bd) { bd = d; bi = i; } });
  return bi;
}

export function autopilotLabel(): string {
  return !flight.autopilot ? 'MANUAL' : flight.paused() ? 'AUTOPILOT ❚❚' : 'AUTOPILOT';
}

export function muteButtonA11y(p: Plate) {
  return {
    pressed: (p.mute || p.solo ? 'true' : 'false') as 'true' | 'false',
    label: p.solo ? `Solo ${p.name}` : `Mute ${p.name}`,
    title: p.solo
      ? `Solo ${p.name} active (shift-click: solo off · click: mute)`
      : `Mute ${p.name} (shift-click: solo)`,
  };
}

export const FX_TYPES: FxType[] = ['ratchet', 'stutter', 'reverse', 'throw'];
export const FX_TITLES: Record<FxType, string> = {
  ratchet: 'repeats that subdivide the step',
  stutter: 'repeats that climb or fall in pitch',
  reverse: 'fragment plays backwards',
  throw: 'Pre-fader tempo-synced delay: THROW WET controls tagged echoes, even at plate LEVEL 0',
};
export const PHRASES = [4, 8, 16, 32];

export interface LayerDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  reset?: number;
  toSlider?: (v: number) => number;
  fromSlider?: (s: number) => number;
  fmt: (v: number) => string;
  apply: (v: number) => void;
}

const P = () => stack.sel;
const restructure = () => {
  const p = P();
  p.overrides.clear();
  p.fxOverrides.clear();
  p.generate();
  engine.retime(p, 'align');
};

export const RHYTHM: LayerDef[] = [
  { key: 'steps', label: 'STEPS', min: 0, max: stack.STEP_CHOICES.length - 1, step: 1,
    toSlider: (v) => nearestIndex(stack.STEP_CHOICES, v), fromSlider: (i) => stack.STEP_CHOICES[i],
    fmt: (v) => String(v), apply: (v) => { P().steps = v; restructure(); } },
  { key: 'tracks', label: 'TRACKS', min: 1, max: 10, step: 1, fmt: (v) => String(v),
    apply: (v) => { P().tracks = v; P().overrides.clear(); P().fxOverrides.clear(); P().generate(); } },
  { key: 'cycle', label: 'CYCLE', min: 0.25, max: 32, step: 0.25,
    fmt: (v) => `${v} BEAT${v === 1 ? '' : 'S'}`, apply: (v) => { P().cycle = v; P().generate(); engine.retime(P(), 'align'); } },
  { key: 'density', label: 'DENSITY', min: 0, max: 1, step: 0.01, fmt: pct, apply: (v) => { P().density = v; P().generate(); } },
  { key: 'scatter', label: 'PATTERN', min: 0, max: 1, step: 0.01, fmt: (v) => (v < 0.5 ? `EVEN ${pct(v)}` : `SCATTER ${pct(v)}`),
    apply: (v) => { P().scatter = v; P().generate(); } },
  { key: 'onBeat', label: 'ON BEAT', min: 0, max: 1, step: 0.01, fmt: pct, apply: (v) => { P().onBeat = v; P().generate(); } },
  { key: 'chance', label: 'CHANCE', min: 0, max: 1, step: 0.01, fmt: pct, apply: (v) => { P().chance = v; } },
  { key: 'rest', label: 'REST', min: 0, max: 1, step: 0.01, fmt: pct, apply: (v) => { P().rest = v; } },
  { key: 'drift', label: 'DRIFT', min: -0.03, max: 0.03, step: 0.0005, reset: 0,
    fmt: (v) => `${signed(v * 100, 2)}%`, apply: (v) => { P().drift = v; engine.retime(P(), 'continuous'); } },
  { key: 'micro', label: 'MICRO', min: 0, max: 1, step: 0.01, fmt: (v) => `${pct(v)} STEP`, apply: (v) => { P().micro = v; P().refresh(); } },
  { key: 'swing', label: 'SWING', min: 0, max: 0.5, step: 0.01, reset: 0, fmt: pct, apply: (v) => { P().swing = v; P().refresh(); } },
  { key: 'heads', label: 'HEADS', min: 1, max: 4, step: 1, fmt: (v) => String(v), apply: (v) => { P().heads = v; P().generate(); } },
  { key: 'fxDensity', label: 'FX', min: 0, max: 1, step: 0.01, fmt: pct, apply: (v) => { P().fxDensity = v; P().assignFx(); } },
  { key: 'level', label: 'LEVEL', min: 0, max: 1.2, step: 0.01, fmt: pct, apply: (v) => { P().level = v; } },
];

export const FRAG: LayerDef[] = [
  { key: 'grainMs', label: 'SIZE', min: 5, max: 600, step: 1,
    toSlider: (v) => Math.round(Math.log(v / 5) / Math.log(120) * 1000) / 1000 * 595 + 5,
    fromSlider: (s) => Math.round(5 * Math.pow(120, (s - 5) / 595)),
    fmt: (v) => `${v} MS`, apply: (v) => { P().grainMs = v; } },
  { key: 'slices', label: 'SLICES', min: 2, max: 64, step: 1, fmt: (v) => String(v), apply: (v) => { P().slices = v; } },
  { key: 'fadeIn', label: 'FADE IN', min: 0, max: 0.5, step: 0.01, fmt: pct, apply: (v) => { P().fadeIn = v; } },
  { key: 'fadeOut', label: 'FADE OUT', min: 0, max: 0.9, step: 0.01, fmt: pct, apply: (v) => { P().fadeOut = v; } },
  { key: 'spread', label: 'PITCH ±', min: 0, max: 24, step: 1, fmt: (v) => `${v} ST`, apply: (v) => { P().spread = v; } },
  { key: 'transpose', label: 'TRANSPOSE', min: -24, max: 24, step: 1, reset: 0, fmt: (v) => `${v > 0 ? '+' : ''}${v} ST`, apply: (v) => { P().transpose = v; } },
];

export const CUTS: Array<{ label: string; value: PlateCut; title: string }> = [
  { label: 'OVERLAP', value: 'overlap', title: 'fragments start anywhere' },
  { label: 'DIVIDE', value: 'divide', title: 'equal slices (see SLICES)' },
  { label: 'TRANSIENT', value: 'transient', title: 'fragments start at detected attacks' },
  { label: 'RANDOM', value: 'random', title: 'a cut mode picked per sound' },
];

export function LayerSlider({ d }: { d: LayerDef }) {
  const p = stack.sel;
  return (
    <Slider
      key={p.index}
      id={d.key}
      label={d.label}
      min={d.min}
      max={d.max}
      step={d.step}
      reset={d.reset}
      toSlider={d.toSlider}
      fromSlider={d.fromSlider}
      fmt={d.fmt}
      value={(p as unknown as Record<string, number>)[d.key]}
      onStart={() => app.startLayerGesture(d.key)}
      onInput={(v) => { d.apply(v); notify(); }}
    />
  );
}

export function KeepSlot({ i }: { i: number }) {
  const s = app.slots[i];
  const pend = engine.pendingOf('scene');
  const active = app.activeSlot === i;
  const queued = !!pend && pend.slot === i;
  const btn = useRef<HTMLButtonElement>(null);
  const press = usePressable(
    (e) => { if (!app.slots[i]) app.keep(i); else app.recall(i, e.shiftKey ? 'phrase' : 'bar'); },
    () => { if (app.slots[i]) app.recall(i, 'phrase'); },
  );
  return (
    <span className="slot-wrap">
      <button
        ref={btn}
        type="button"
        {...press}
        className={'slot' + (s ? '' : ' empty') + (active ? ' active' : '') + (queued ? ' queued' : '')}
        title={s ? `Slot ${i + 1}: click = next bar · shift-click or hold = next phrase · Delete releases` : `Empty: click to keep into slot ${i + 1}`}
        aria-label={`Slot ${i + 1}, ${s ? 'kept' : 'empty'}${active ? ', playing' : ''}${queued ? ', queued' : ''}`}
        aria-pressed={active ? 'true' : 'false'}
        onKeyDown={(e) => {
          if ((e.key === 'Delete' || e.key === 'Backspace') && app.slots[i]) {
            e.preventDefault();
            app.release(i);
          }
        }}
      >
        {String(i + 1)}
      </button>
      {s && (
        <button
          type="button"
          className="x"
          aria-label={`Release slot ${i + 1}`}
          onClick={() => { app.release(i); btn.current?.focus(); }}
        >
          ×
        </button>
      )}
    </span>
  );
}

export function HoldButton({ id, k, title, children }: { id: string; k: string; title: string; children: string }) {
  const [held, setHeld] = useState(false);
  const pointer = useRef<number | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const off = () => {
    const idCur = pointer.current;
    if (idCur === null) return;
    pointer.current = null;
    app.holdKey(k, false);
    setHeld(false);
    const el = btnRef.current;
    try {
      if (el && el.hasPointerCapture(idCur)) el.releasePointerCapture(idCur);
    } catch { /* ignore */ }
  };
  const release = (e: { pointerId: number }) => { if (e.pointerId === pointer.current) off(); };
  useEffect(() => {
    const hidden = () => { if (document.hidden) off(); };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', off);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', off);
      document.removeEventListener('visibilitychange', hidden);
      off();
    };
  }, [k, flight.on]);
  return (
    <button
      ref={btnRef}
      id={id}
      type="button"
      className={'ghost' + (held ? ' on' : '')}
      title={title}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || pointer.current !== null) return;
        e.preventDefault();
        if (app.holdKey(k, true)) {
          pointer.current = e.pointerId;
          setHeld(true);
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        }
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
    >
      {children}
    </button>
  );
}

export function Toast() {
  const { text, n } = app.toastMsg;
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!n) return;
    setShow(true);
    const t = setTimeout(() => setShow(false), 2400);
    return () => clearTimeout(t);
  }, [n]);
  return <div id="toast" role="status" aria-live="polite" className={show ? 'show' : undefined}>{text}</div>;
}

/** Visually hidden live region: cleared, then filled a beat later so a repeat is re-announced. */
export function LiveRegion() {
  const { text, n } = app.announceMsg;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const r = ref.current;
    if (!n || !r) return;
    r.textContent = '';
    const t = setTimeout(() => { r.textContent = text; }, 30);
    return () => clearTimeout(t);
  }, [n, text]);
  return <div id="sr-live" className="sr-only" role="status" aria-live="polite" ref={ref}></div>;
}

/** Drop audio files anywhere on the page to sample them. */
export function useFileDrop() {
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    const set = (on: boolean) => { if (app.dragover !== on) { app.dragover = on; document.body.classList.toggle('dragover', on); } };
    const ac = new AbortController();
    const o = { signal: ac.signal };
    window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; set(true); }, o);
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); }, o);
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) set(false); }, o);
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      set(false);
      app.addFiles(e.dataTransfer!.files);
    }, o);
    return () => ac.abort();
  }, []);
}

/** Shared Sounds controls + SoundList used by Classic Panel and Proto Inspector. */
export function SoundsContent() {
  const fileInput = useRef<HTMLInputElement>(null);
  const list = sounds.list;
  const mic = app.mic;
  return (
    <>
      <div id="dropzone" className="dropzone" onClick={() => fileInput.current?.click()}>
        <button id="btn-add-sounds" className="add" type="button">＋ ADD SOUNDS</button>
        <small>click or drop audio files · they feed every plate</small>
      </div>
      <input
        type="file"
        id="file-input"
        hidden
        accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aac,.aif,.aiff"
        multiple
        ref={fileInput}
        onChange={(e) => { const files = Array.from(e.target.files || []); e.target.value = ''; app.addFiles(files); }}
      />
      <div className="row">
        <button id="btn-mic" type="button" className={mic.state === 'recording' ? 'rec' : undefined} title="Record from microphone (max 20 s)" onClick={() => app.toggleMic()}>
          {mic.state === 'starting' ? '… ALLOW MIC' : mic.state === 'recording' ? `■ STOP ${mic.elapsed.toFixed(1)}s` : '● REC MIC'}
        </button>
        <button
          id="btn-resample"
          type="button"
          className={app.resampling ? 'rec' : undefined}
          aria-busy={app.resampling ? 'true' : undefined}
          title="Capture 4 s of the machine itself as a new sound"
          onClick={() => app.resample()}
        >
          {app.resampling ? '⟲ CAPTURING…' : '⟲ RESAMPLE 4s'}
        </button>
        <Toggle id="btn-builtins" on={list.some((s) => s.builtin && s.enabled)} title="Enable / disable synthesized sources" onClick={() => app.toggleBuiltins()}>BUILT-INS</Toggle>
        <button
          id="btn-clear-sounds"
          type="button"
          disabled={!list.some((s) => !s.builtin || s.enabled) && app.importsPending === 0 && mic.state === 'idle' && !app.resampling}
          title="Remove all added sounds and turn off built-ins; keep patterns and layer settings"
          onClick={() => app.clearSounds()}
        >
          CLEAR ALL
        </button>
      </div>
      <SoundList />
    </>
  );
}

/** Shared Output & Project controls used by Classic Panel and Proto Inspector. */
export function OutputContent() {
  const projectInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <Seg
        id="len-row"
        value={exporter.phrases}
        onPick={(v) => app.setExportPhrases(v)}
        items={[1, 2, 4].map((n) => ({ label: `${n} PHRASE${n > 1 ? 'S' : ''}`, value: n }))}
      />
      <Seg
        id="loop-row"
        value={exporter.mode}
        onPick={(v) => app.setExportMode(v)}
        items={[
          { label: 'LOOP', value: 'loop', title: 'Capture the current position and pattern at click: exact length at the current project BPM, with continuous grains, choke and effects across the loop boundary' },
          { label: 'AS PLAYED', value: 'tail', title: 'Performance from PLAY bar 1, with recorded tempo and motion history, plus 4 s of reverb/delay tail' },
        ] as Array<{ label: string; value: typeof exporter.mode; title: string }>}
      />
      <div className="row">
        <button
          id="btn-export-wav"
          type="button"
          title={exporter.mode === 'loop'
            ? 'Render a fresh loop from the current position and pattern captured at click (offline, seeded)'
            : 'Render the performance from PLAY bar 1, plus 4 s of tail (offline, seeded)'}
          disabled={app.exportBusy}
          onClick={() => app.runExport('wav')}
        >
          ⤓ EXPORT WAV
        </button>
        <button
          id="btn-export-stems"
          type="button"
          title="One WAV per audible plate, zipped"
          disabled={app.exportBusy}
          onClick={() => app.runExport('stems')}
        >
          ⤓ STEMS .ZIP
        </button>
      </div>
      <p className="hint" id="export-status" role="status">{app.exportStatus ?? app.exportSummary()}</p>
      <div className="sub-head">PROJECT</div>
      <div className="row">
        <button
          id="btn-save-project"
          type="button"
          title="Download the whole machine as a .json file: settings, plates, keep slots, flight and your sounds"
          onClick={() => app.saveProject()}
        >
          ⤓ SAVE .JSON
        </button>
        <button
          id="btn-open-project"
          type="button"
          title="Open a saved .json project (replaces the current machine)"
          onClick={() => projectInput.current?.click()}
        >
          ⤒ OPEN .JSON
        </button>
        <button
          id="btn-share"
          type="button"
          title="Copy a link to this setup, including settings and sounds"
          disabled={app.shareBusy}
          onClick={() => app.share()}
        >
          {app.shareBusy ? 'SHARING…' : 'SHARE'}
        </button>
      </div>
      <input
        type="file"
        id="project-input"
        hidden
        accept=".json,application/json"
        ref={projectInput}
        onChange={(e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) app.openProject(f); }}
      />
      <p className="hint" id="export-flight-note" hidden={!flight.on}>
        LOOP captures your current ship position, heading and plate pattern at click — manual or autopilot, playing or stopped. AS PLAYED renders the performance from PLAY bar 1, including its flight history.
      </p>
    </>
  );
}

/** Shared stage wheel handler: adjusts sensor radius in flight or camera zoom otherwise. */
export function handleStageWheel(e: WheelEvent) {
  if (e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  if (flight.on) {
    flight.R = clamp(flight.R * Math.exp(-e.deltaY * 0.001), 0.06, 0.8);
    notify();
    return;
  }
  view.zoom = clamp(view.zoom * Math.exp(e.deltaY * 0.001), 0.45, 2.2);
  notify();
}

/** Shared keyboard cell-cursor navigation & chip/FX editing (used by Stage, ProtoStage, PlateMatrix). */
export function handleCellCursorKey(e: { key: string; shiftKey: boolean }): boolean {
  const c = app.cell;
  if (e.key === 'ArrowLeft') { c.sector--; app.syncCell(true); return true; }
  if (e.key === 'ArrowRight') { c.sector++; app.syncCell(true); return true; }
  if (e.key === 'ArrowUp') { c.track++; app.syncCell(true); return true; }
  if (e.key === 'ArrowDown') { c.track--; app.syncCell(true); return true; }
  if (e.key === 'PageUp') { app.select(stack.selected + 1); app.syncCell(true); return true; }
  if (e.key === 'PageDown') { app.select(stack.selected - 1); app.syncCell(true); return true; }
  if (e.key === 'Enter') {
    app.syncCell(false);
    const p = stack.sel;
    const chip = p.chips.find((x) => x.key === c.track * p.steps + c.sector);
    if (e.shiftKey) {
      if (chip) {
        history.push('chip fx');
        const fx = p.cycleFx(chip);
        app.announce(`FX ${fx || 'none'}`);
        app.toast(`${p.name} · T${c.track} S${c.sector} → ${fx || 'no fx'}`);
      }
    } else {
      history.push('chip');
      const added = p.toggleCell(c.track, c.sector);
      app.toast(`${p.name} · chip ${added ? 'added' : 'removed'} at T${c.track} S${c.sector}`);
      app.announce(`chip ${added ? 'added' : 'removed'}`);
    }
    app.syncCell(false);
    return true;
  }
  return false;
}

/** Shared stage keyboard handler: cell cursor, flight look, orbit/zoom/reset. */
export function handleStageKeyDown(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const V = view;
  let handled = true;
  if (flight.on && e.key.startsWith('Arrow')) {
    const d = 0.06;
    if (e.key === 'ArrowLeft') flight.look(-d, 0);
    else if (e.key === 'ArrowRight') flight.look(d, 0);
    else if (e.key === 'ArrowUp') flight.look(0, d);
    else flight.look(0, -d);
  } else if (handleCellCursorKey(e)) {
    // handled by shared cell cursor navigation / chip edit
  } else if (e.key === '[') V.dragYaw -= 0.08;
  else if (e.key === ']') V.dragYaw += 0.08;
  else if (e.key === '-') V.zoom = clamp(V.zoom * 1.1, 0.45, 2.2);
  else if (e.key === '=' || e.key === '+') V.zoom = clamp(V.zoom / 1.1, 0.45, 2.2);
  else if (e.key === '0') { V.dragYaw = 0; V.dragPitch = 0; V.zoom = 1; }
  else handled = false;
  if (handled) { notify(); e.preventDefault(); e.stopPropagation(); }
}
