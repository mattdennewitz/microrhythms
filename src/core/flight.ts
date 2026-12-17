/* Flight: pilot a ship through the stack as if the plates were asteroid fields.
 *
 * The ship is a moving read head. For every plate whose plane is within the
 * sensor radius R, the ship's position projected into that plate's plane gives
 * a radius r_s and an angle θ_s. A chip "passes the ship" when its rotating
 * angle crosses θ_s, and it sounds if its track is within R of the ship in 3D.
 * Crossings are solved exactly, like the fixed heads, on the relative phase
 * ψ(B) = φ(B) − θ_s(B), linear within each scheduling window.
 *
 * Where you park relative to a plate's fixed read head sets a second hit for
 * each chip Δθ/ω later: a flam that tightens to nothing as you fly into the
 * head and opens into its own rhythm as you pull away. Radius picks tracks,
 * the sensor radius sets how many, and depth sets which plates you hear.
 */
import { TAU, clamp, lerp, mulberry32 } from './util';
import { engine, type ClockSeg } from './engine';
import { stack } from './stack';
import type { Plate } from './stack';
import { view } from './view';
import type { Chip, MotionSeg, Pose } from './types';

/** 'auto' while the autopilot flies the path, 'manual' while flown by hand, 'seq' for the teleport sequencer. */
export type FlightMode = 'auto' | 'manual' | 'seq';
/** How the teleport sequencer transitions between steps. */
export type SeqTransition = 'jump' | 'glide';
/** One step in a generated teleport sequence. */
export interface SeqStep { plate: number; pos: number[]; fwd: number[]; beats: number; startBeat: number }
/** Beat-clock anchor for the teleport sequencer: from song beat b0, phase is phase0 + speed·(B − b0). */
export interface SeqAnchor { b0: number; phase0: number; speed: number }
/** Frozen snapshot of a teleport sequence for history and export replay. */
export interface SeqSnapshot {
  steps: SeqStep[]; totalBeats: number; transition: SeqTransition; glide: number;
  anchor: SeqAnchor; prevAnchor: SeqAnchor | null; skipFirstGlide: boolean;
  lookYaw: number; lookPitch: number;
}
/** Evaluated sequencer pose at a given sequence phase. */
export interface SeqEval {
  stepIndex: number; step: SeqStep; stepProgress: number; gliding: boolean;
  pos: number[]; fwd: number[];
}
/** Autopilot anchor: from clock time t0 the path phase is tau0 + speed·(t − t0). */
export interface ApAnchor { t0: number; tau0: number; speed: number }
/** Ease-in from where the ship was when the autopilot engaged. */
export interface Blend { from: number[]; t0: number; dur: number }
/** One entry of the flight history since PLAY. */
export interface HistSeg { t0: number; listenerT0: number; active: boolean; mode: FlightMode; ap: ApAnchor; blend: Blend | null; pose: Pose; seq?: SeqSnapshot | null }
/** The actual listener pose, in either flight mode or while landed. */
export interface TrackSample extends Pose { t: number; cut?: boolean }
/** A point of the ship path the scheduler used (also the engine's window cursor). */
export interface Knot { t: number; pos: number[]; interval?: number }
export type SensorCursor = Knot;
/** Live: the ship path over the window being scheduled (linear between its ends). */
export interface ShipWindow { ta: number; tb: number; posA: number[]; posB: number[] }
/** Ship position in a plate's plane. */
export interface Polar { dx: number; r: number; th: number }
/** Camera pose for the renderer and the listener. */
export interface ShipPose extends Pose { right: number[] }
/** Flight state at landing (resumed on take-off, saved in projects). */
export interface FlightState {
  pos: number[]; autopilot: boolean; tau: number; yaw: number; pitch: number;
  lookYaw: number; lookPitch: number; fwd: number[];
}
/** HUD info for the nearest plate in range. */
export interface NearInfo {
  plate: Plate; dx: number; r: number; th: number; flamMs: number; stepMs: number;
  inside: boolean; steps: number; inSlice: number; totalChips: number;
}
/** Destination returned by teleport(). */
export interface TeleportResult {
  plate: Plate; dx: number; r: number; th: number;
}
/** Flight parameters the engine schedules with: the live ship or an export's frozen copy. */
export interface FlightCtx {
  /** Right-continuous path; before requests the left limit at a transition. */
  shipAt: (t: number, before?: boolean) => number[];
  headMix: number;
  falloff: number;
  R: number;
  sensorGain: number;
  useChance: boolean;
  /** Corners of a recorded path inside (a, b), in the context's time. */
  knotsIn?: (a: number, b: number) => number[];
  /** Whether flight treatment applies at this time (AS PLAYED may include landings). */
  activeAt?: (t: number, before?: boolean) => boolean;
  /** Listener treatment changes at the actual control time, not the sensor horizon. */
  listenerActiveAt?: (t: number, before?: boolean) => boolean;
  listenerKnotsIn?: (a: number, b: number) => number[];
}
/** A frozen copy of the flight for an export (see exportCtx). */
export interface ExportFlightCtx extends FlightCtx {
  moving: boolean;
  poseAt: (tOff: number, before?: boolean) => Pose;
  /** Click-time plate geometry, shared by sensors, source panners and proximity. */
  plateX: (p: Plate) => number;
  beltHalf: number;
  chipX: (p: Plate, c: Chip) => number;
  where: string;
  liveT?: (tOff: number) => number;
}
/** A sensor crossing found by scanPlate. */
export interface SensorHit { B: number; c: Chip; th: number; d: number }
/** What the flight scheduler needs from the engine it's called with (live, or an
 *  export's offline copy made with Object.create(engine)). */
export interface FlightEngine {
  offline: boolean;
  sensorCursor: SensorCursor | null;
  shipWin: ShipWindow | null;
  motions: Map<Plate, MotionSeg[]> | null;
  onlyPlate: Plate | null;
  timeAtBeat(B: number): number;
  beatAt(t: number): number;
  plates?: () => Plate[];
  restAt?: (p: Plate, B: number) => boolean;
  plateX?: (p: Plate) => number;
  beltHalf?: () => number;
  chipX?: (p: Plate, c: Chip) => number;
  fire(p: Plate, c: Chip, t: number, headAngle: number, B: number, gainMul?: number,
    extra?: { sensor: boolean; dist: number } | null): void;
}

// AS PLAYED: at most 4 phrases × 32 bars × 4 beats = 512 beats from PLAY,
// plus a 4 s tail (at most 16 beats at 240 BPM).
const REPLAY_BEATS = 528;

const wrapPi = (a: number) => a - TAU * Math.round(a / TAU);
const norm = (a: number[]) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp3 = (a: number[], b: number[], f: number) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
const copyPose = (p: Pose): Pose => ({ pos: p.pos.slice(), fwd: p.fwd.slice(), up: p.up.slice() });

const SEQ_BEAT_POOL = [1, 1.5, 1.5, 2, 2, 2.5, 3, 3, 4, 4, 6];

function glideBeatsFor(step: SeqStep, transition: SeqTransition, glide = 0.4): number {
  return transition === 'glide' ? clamp(step.beats * glide, 0, step.beats) : 0;
}

function blendFwd(a: number[], b: number[], s: number): number[] {
  const yawA = Math.atan2(a[2], a[0]), yawB = Math.atan2(b[2], b[0]);
  const pitchA = Math.asin(clamp(a[1], -1, 1)), pitchB = Math.asin(clamp(b[1], -1, 1));
  const yaw = yawA + wrapPi(yawB - yawA) * s;
  const pitch = clamp(lerp(pitchA, pitchB, s), -1.45, 1.45);
  const cp = Math.cos(pitch);
  return [cp * Math.cos(yaw), Math.sin(pitch), cp * Math.sin(yaw)];
}

function applyFreeLook(f: number[], lookYaw: number, lookPitch: number): number[] {
  if (!lookYaw && !lookPitch) return f;
  const yaw = Math.atan2(f[2], f[0]) + lookYaw;
  const pitch = clamp(Math.asin(clamp(f[1], -1, 1)) + lookPitch, -1.45, 1.45);
  const cp = Math.cos(pitch);
  return [cp * Math.cos(yaw), Math.sin(pitch), cp * Math.sin(yaw)];
}

function poseFromPosFwd(pos: number[], fwd: number[]): Pose {
  const f = norm(fwd);
  const right = norm(cross(f, [0, 1, 0]));
  return { pos: pos.slice(), fwd: f, up: cross(right, f) };
}

function copySeqSnap(snap: SeqSnapshot): SeqSnapshot {
  return {
    steps: snap.steps.map((s) => ({ ...s, pos: s.pos.slice(), fwd: s.fwd.slice() })),
    totalBeats: snap.totalBeats,
    transition: snap.transition,
    glide: snap.glide,
    anchor: { ...snap.anchor },
    prevAnchor: snap.prevAnchor ? { ...snap.prevAnchor } : null,
    skipFirstGlide: snap.skipFirstGlide,
    lookYaw: snap.lookYaw,
    lookPitch: snap.lookPitch,
  };
}

function seqPhaseFromAnchor(anchor: SeqAnchor, prevAnchor: SeqAnchor | null, B: number): number {
  const a = prevAnchor && B < anchor.b0 ? prevAnchor : anchor;
  if (B < a.b0) return a.phase0;
  return a.phase0 + a.speed * (B - a.b0);
}

function evalSeq(snap: SeqSnapshot, phase: number, before = false): SeqEval {
  const steps = snap.steps, N = steps.length, T = snap.totalBeats;
  if (!N || T <= 0) {
    const fwd = applyFreeLook([1, 0, 0], snap.lookYaw, snap.lookPitch);
    return {
      stepIndex: 0,
      step: { plate: 0, pos: [0, 0.5, 0], fwd: [1, 0, 0], beats: 1, startBeat: 0 },
      stepProgress: 0, gliding: false, pos: [0, 0.5, 0], fwd,
    };
  }
  let u = ((phase % T) + T) % T;
  if (Math.abs(u - T) < 1e-12) u = 0;
  let i = 0;
  for (let k = N - 1; k >= 0; k--) {
    if (u >= steps[k].startBeat - 1e-12) { i = k; break; }
  }
  if (before && phase > 1e-12 && Math.abs(u - steps[i].startBeat) < 1e-12) {
    const prevIdx = (i - 1 + N) % N;
    const prev = steps[prevIdx];
    return {
      stepIndex: prevIdx, step: prev, stepProgress: 1, gliding: false,
      pos: prev.pos.slice(), fwd: applyFreeLook(prev.fwd, snap.lookYaw, snap.lookPitch),
    };
  }
  const step = steps[i];
  const local = clamp(u - step.startBeat, 0, step.beats);
  const stepProgress = step.beats > 0 ? clamp(local / step.beats, 0, 1) : 1;
  const g = glideBeatsFor(step, snap.transition, snap.glide);
  const suppress = snap.skipFirstGlide && i === 0 && phase >= -1e-12 && phase < g;
  if (g > 0 && !suppress && local < g) {
    const prev = steps[(i - 1 + N) % N];
    const f = clamp(local / g, 0, 1);
    const s = f * f * (3 - 2 * f);
    const rA = Math.hypot(prev.pos[1], prev.pos[2]), thA = Math.atan2(prev.pos[1], -prev.pos[2]);
    const rB = Math.hypot(step.pos[1], step.pos[2]), thB = Math.atan2(step.pos[1], -step.pos[2]);
    const x = lerp(prev.pos[0], step.pos[0], s);
    const r = lerp(rA, rB, s);
    const th = thA + wrapPi(thB - thA) * s;
    const pos = [x, r * Math.sin(th), -r * Math.cos(th)];
    const fwd = applyFreeLook(blendFwd(prev.fwd, step.fwd, s), snap.lookYaw, snap.lookPitch);
    return { stepIndex: i, step, stepProgress, gliding: true, pos, fwd };
  }
  return {
    stepIndex: i, step, stepProgress, gliding: false,
    pos: step.pos.slice(), fwd: applyFreeLook(step.fwd, snap.lookYaw, snap.lookPitch),
  };
}

function seqKnotsInBeats(snap: SeqSnapshot, Ba: number, Bb: number): number[] {
  const N = snap.steps.length, T = snap.totalBeats;
  if (!N || T <= 0 || Bb <= Ba) return [];
  const out: number[] = [];
  const split = snap.prevAnchor && snap.anchor.b0 > Ba + 1e-12 && snap.anchor.b0 < Bb - 1e-12;
  const pieces: Array<{ sa: number; sb: number; a: SeqAnchor }> = split
    ? [{ sa: Ba, sb: snap.anchor.b0, a: snap.prevAnchor! }, { sa: snap.anchor.b0, sb: Bb, a: snap.anchor }]
    : [{ sa: Ba, sb: Bb, a: snap.prevAnchor && Bb <= snap.anchor.b0 ? snap.prevAnchor : snap.anchor }];
  if (split) out.push(snap.anchor.b0);
  for (const { sa, sb, a } of pieces) {
    if (a.speed <= 0) continue;
    const effA = Math.max(sa, a.b0);
    if (sb <= effA) continue;
    const pA = a.phase0 + a.speed * (effA - a.b0);
    const pB = a.phase0 + a.speed * (sb - a.b0);
    if (pB <= pA) continue;
    const c0 = Math.floor(pA / T);
    for (let c = c0; c * T < pB; c++) {
      for (let i = 0; i < N; i++) {
        const step = snap.steps[i];
        const phStart = c * T + step.startBeat;
        if (phStart > pA && phStart < pB) {
          const B = a.b0 + (phStart - a.phase0) / a.speed;
          if (B > sa + 1e-12 && B < sb - 1e-12) out.push(B);
        }
        if (snap.transition === 'glide') {
          const g = glideBeatsFor(step, 'glide', snap.glide);
          const phEnd = phStart + g;
          if (g > 0 && phEnd > pA && phEnd < pB && !(snap.skipFirstGlide && c === 0 && i === 0)) {
            const Be = a.b0 + (phEnd - a.phase0) / a.speed;
            if (Be > sa + 1e-12 && Be < sb - 1e-12) out.push(Be);
          }
        }
      }
    }
  }
  out.sort((x, y) => x - y);
  const dedup: number[] = [];
  for (const v of out) if (!dedup.length || v - dedup[dedup.length - 1] > 1e-12) dedup.push(v);
  return dedup;
}

function pickTeleportSpot(rnd: () => number, R: number, avoidPlate?: number, prevTh?: number): TeleportResult & { pos: number[]; fwd: number[] } {
  const plates = stack.plates;
  const anySolo = stack.anySolo();
  const audible = plates.filter((p) => p.audible(anySolo));
  const withChips = audible.filter((p) => p.chips.length > 0);
  const basePool = withChips.length ? withChips : audible.length ? audible : plates;
  let pool = basePool;
  if (avoidPlate !== undefined && basePool.length > 1 && rnd() < 0.85) {
    const filtered = basePool.filter((pl) => pl.index !== avoidPlate);
    if (filtered.length) pool = filtered;
  }
  const p = pool[Math.floor(rnd() * pool.length)];
  const c = p.chips.length ? p.chips[Math.floor(rnd() * p.chips.length)] : null;
  const X = view.plateX(p);
  const bh = view.beltHalf();
  const Xc = c ? view.chipX(p, c) : X;
  const jx = (rnd() * 2 - 1) * Math.min(R * 0.4, Math.max(0.03, bh * 0.45));
  const x = bh > 0 ? clamp(Xc + jx, X - bh, X + bh) : X + (rnd() * 2 - 1) * R * 0.25;
  const baseR = c ? c.radius : (p.rIn + p.rOut) * 0.5;
  const jr = (rnd() * 2 - 1) * Math.min(R * 0.3, (p.rOut - p.rIn) * 0.35);
  const r = clamp(baseR + jr, Math.max(0.12, p.rIn), p.rOut);
  let th = rnd() * TAU;
  if (p.index === avoidPlate && prevTh !== undefined) {
    for (let tries = 0; tries < 8 && Math.abs(wrapPi(th - prevTh)) < 0.9; tries++) th = rnd() * TAU;
  }
  const pos = [x, r * Math.sin(th), -r * Math.cos(th)];
  const xs = plates.map((pl) => view.plateX(pl));
  const midX = (Math.min(...xs) + Math.max(...xs)) * 0.5;
  const dir = p.dir >= 0 ? 1 : -1;
  const tx = midX - x >= 0 ? 0.25 : -0.25;
  const fwd = norm([tx, Math.cos(th) * -dir, Math.sin(th) * -dir]);
  return { plate: p, dx: x - X, r, th, pos, fwd };
}

function beatAtClock(clock: ClockSeg[], t: number): number {
  let s = clock[0];
  for (let i = clock.length - 1; i >= 0; i--) if (clock[i].t0 <= t) { s = clock[i]; break; }
  return s.b0 + (t - s.t0) * s.bps;
}

function timeAtBeatClock(clock: ClockSeg[], B: number): number {
  let s = clock[0];
  for (let i = clock.length - 1; i >= 0; i--) if (clock[i].b0 <= B) { s = clock[i]; break; }
  return s.t0 + (B - s.b0) / s.bps;
}

/** Exact constant-input solution of v' = a - k v, p' = v. */
function advance(pos: number[], vel: number[], a: number[], k: number, dt: number): { pos: number[]; vel: number[] } {
  const damp = Math.exp(-k * dt), integral = -Math.expm1(-k * dt) / k;
  return {
    pos: pos.map((p, i) => p + a[i] / k * dt + (vel[i] - a[i] / k) * integral),
    vel: vel.map((v, i) => a[i] / k + (v - a[i] / k) * damp),
  };
}

export const flight = {
  on: false,
  autopilot: true,
  seqOn: false,
  savedSeqOn: false,
  seqTransition: 'jump' as SeqTransition,
  seqGlide: 0.4,
  seqSteps: [] as SeqStep[],
  seqTotalBeats: 0,
  seqSeed: 0,
  seqAnchor: { b0: 0, phase0: 0, speed: 1 } as SeqAnchor,
  prevSeqAnchor: null as SeqAnchor | null,
  lastSeqPhase: 0,
  seqSkipFirstGlide: false,
  seqCur: null as { index: number; progress: number; gliding: boolean } | null,
  seqTrackCut: false,
  lastSeqStepIdx: -1,
  R: 0.38,           // sensor radius (world units)
  sensorGain: 1,
  headMix: 0.3,      // level of the plates' fixed heads while flying
  useChance: false,  // sensor hits ignore plate CHANCE: everything you pass sounds
  falloff: 0.32,     // PROXIMITY: distance at which a fixed-head grain drops to half level
  thrust: 1,         // manual thrust / autopilot speed multiplier
  pos: [-5, 0.6, -0.4] as number[],
  vel: [0, 0, 0] as number[],
  yaw: 0, pitch: 0,             // manual heading
  lookYaw: 0, lookPitch: 0,     // free-look offset (drag) on top of autopilot heading
  fwdSmooth: [1, 0, 0] as number[],
  keys: new Set<string>(),
  saved: null as FlightState | null, // flight state at the last landing (resumed on take-off)
  hist: [] as HistSeg[],        // since PLAY: [{t0, mode:'auto'|'manual', ap, blend}]
  track: [] as TrackSample[],   // since PLAY: actual auto/manual/landed listener poses
  knots: [] as Knot[],          // since PLAY, the ship path the scheduler used [{t, pos}] (piecewise linear)
  tNow: 0,                      // clock time of the last update
  ap: { t0: 0, tau0: 0, speed: 1 } as ApAnchor,
  stats: { sensor: 0 },
  near: null as NearInfo | null, // HUD info for the nearest plate in range
  // created later by the old code: declared for TS, starting at the value it observed (undefined)
  prevAp: undefined as ApAnchor | null | undefined,
  blend: undefined as Blend | null | undefined,
  lastTau: undefined as number | undefined,

  clock(): number {
    const E = engine;
    return E.ctx && E.playing ? E.ctx.currentTime : performance.now() / 1000;
  },

  // ------------------------------------------------------------ autopilot
  /** Closed-form path: ping-pong along the axis while swinging in radius and
   *  in angle around the read-head side of the plates. */
  /** Path phase. The autopilot only cruises while the music plays: stopped, the
   *  phase is frozen where playback stopped, and resumes from there on play. */
  tau(t: number): number {
    if (this.paused()) return this.ap.tau0;
    const ap = this.prevAp && t < this.ap.t0 ? this.prevAp : this.ap;
    return ap.tau0 + ap.speed * (t - ap.t0);
  },
  paused(): boolean { return this.on && !engine.playing; },
  PERIOD: 110,       // seconds for one ping-pong along the stack (at SPEED ×1)
  span(): [number, number] {
    const xs = stack.plates.map((p) => view.plateX(p));
    return [Math.min(...xs) - 0.7, Math.max(...xs) + 0.5];
  },
  /** Annulus centre and half-width interpolated along the axis between plates,
   *  so the path threads the fields instead of missing them. */
  lane(x: number): { mid: number; half: number } {
    const ps = stack.plates.map((p) => ({ x: view.plateX(p), mid: (p.rIn + p.rOut) / 2, half: (p.rOut - p.rIn) / 2 }))
      .sort((a, b) => a.x - b.x);
    if (x <= ps[0].x) return ps[0];
    for (let i = 1; i < ps.length; i++) {
      if (x <= ps[i].x) {
        const f = (x - ps[i - 1].x) / (ps[i].x - ps[i - 1].x);
        const s = 0.5 - 0.5 * Math.cos(Math.PI * f);
        return { mid: lerp(ps[i - 1].mid, ps[i].mid, s), half: lerp(ps[i - 1].half, ps[i].half, s) };
      }
    }
    return ps[ps.length - 1];
  },
  /** Autopilot position, eased in from where the ship was when autopilot engaged. */
  apPos(t: number): number[] { return this.ease(this.pathPos(t), this.blend, t); },
  ease(raw: number[], b: Blend | null | undefined, t: number): number[] {
    if (!b) return raw;
    const f = clamp((t - b.t0) / b.dur, 0, 1);
    if (f >= 1) return raw;
    const s = f * f * (3 - 2 * f);
    return lerp3(b.from, raw, s);
  },
  /** Capture the autopilot geometry, not the mutable stack/view used by live flight. */
  capturePath(): (tau: number) => number[] {
    const ps = stack.plates.map((p) => ({ x: view.plateX(p), mid: (p.rIn + p.rOut) / 2, half: (p.rOut - p.rIn) / 2 }))
      .sort((a, b) => a.x - b.x);
    const x0 = ps[0].x - 0.7, x1 = ps[ps.length - 1].x + 0.5;
    const period = this.PERIOD, head = stack.HEAD;
    return (tau: number) => {
      const x = lerp(x0, x1, 0.5 - 0.5 * Math.cos(TAU * tau / period));
      let lane = ps[ps.length - 1];
      if (x <= ps[0].x) lane = ps[0];
      else for (let i = 1; i < ps.length; i++) if (x <= ps[i].x) {
        const f = 0.5 - 0.5 * Math.cos(Math.PI * (x - ps[i - 1].x) / (ps[i].x - ps[i - 1].x));
        lane = { x, mid: lerp(ps[i - 1].mid, ps[i].mid, f), half: lerp(ps[i - 1].half, ps[i].half, f) };
        break;
      }
      const r = lane.mid + lane.half * 0.85 * Math.sin(TAU * tau / 23);
      const th = head + 0.45 + 0.42 * Math.sin(TAU * tau / 41);
      return [x, r * Math.sin(th), -r * Math.cos(th)];
    };
  },

  mode(): FlightMode { return this.seqOn ? 'seq' : this.autopilot ? 'auto' : 'manual'; },
  seqSnapshot(): SeqSnapshot {
    return copySeqSnap({
      steps: this.seqSteps, totalBeats: this.seqTotalBeats, transition: this.seqTransition, glide: this.seqGlide,
      anchor: this.seqAnchor, prevAnchor: this.prevSeqAnchor, skipFirstGlide: this.seqSkipFirstGlide,
      lookYaw: this.lookYaw, lookPitch: this.lookPitch,
    });
  },
  seqPhaseAtBeat(B: number): number {
    if (this.paused()) return this.seqAnchor.phase0;
    return seqPhaseFromAnchor(this.seqAnchor, this.prevSeqAnchor, B);
  },
  currentSeqPhase(): number {
    return engine.playing ? this.seqPhaseAtBeat(engine.songBeat(engine.visualTime())) : this.seqAnchor.phase0;
  },
  seqEvalAtBeat(B: number, before = false, includeLook = true): SeqEval {
    return evalSeq({
      steps: this.seqSteps, totalBeats: this.seqTotalBeats, transition: this.seqTransition, glide: this.seqGlide,
      anchor: this.seqAnchor, prevAnchor: this.prevSeqAnchor, skipFirstGlide: this.seqSkipFirstGlide,
      lookYaw: includeLook ? this.lookYaw : 0, lookPitch: includeLook ? this.lookPitch : 0,
    }, this.seqPhaseAtBeat(B), before);
  },
  seqPosAt(t: number, before = false): number[] {
    const B = engine.playing ? engine.beatAt(t) : 0;
    return this.seqEvalAtBeat(B, before).pos;
  },
  seqKnotsIn(ta: number, tb: number): number[] {
    if (!this.seqOn || !this.seqSteps.length || !engine.playing) return [];
    const Ba = engine.beatAt(ta), Bb = engine.beatAt(tb);
    return seqKnotsInBeats({
      steps: this.seqSteps, totalBeats: this.seqTotalBeats, transition: this.seqTransition, glide: this.seqGlide,
      anchor: this.seqAnchor, prevAnchor: this.prevSeqAnchor, skipFirstGlide: this.seqSkipFirstGlide,
      lookYaw: 0, lookPitch: 0,
    }, Ba, Bb).map((B) => engine.timeAtBeat(B)).filter((t) => t > ta + 1e-12 && t < tb - 1e-12);
  },
  consumeTrackCut(): boolean { const c = this.seqTrackCut; this.seqTrackCut = false; return c; },

  generateSeq(seed?: number): SeqStep[] {
    const s = (seed === undefined ? Math.random() * 0xffffffff : seed) >>> 0;
    this.seqSeed = s;
    const rnd = mulberry32(s);
    const count = 6 + Math.floor(rnd() * 5);
    const lengths: number[] = [];
    for (let i = 0; i < count; i++) {
      let len = SEQ_BEAT_POOL[Math.floor(rnd() * SEQ_BEAT_POOL.length)];
      for (let tries = 0; tries < 4 && i > 0 && len === lengths[i - 1]; tries++) {
        len = SEQ_BEAT_POOL[Math.floor(rnd() * SEQ_BEAT_POOL.length)];
      }
      lengths.push(len);
    }
    const isMonotonic = (arr: number[]) => {
      let nonDec = true, nonInc = true;
      for (let i = 1; i < arr.length; i++) {
        if (arr[i] < arr[i - 1]) nonDec = false;
        if (arr[i] > arr[i - 1]) nonInc = false;
      }
      return nonDec || nonInc;
    };
    if (isMonotonic(lengths) && new Set(lengths).size > 1) {
      for (let tries = 0; tries < 8 && isMonotonic(lengths); tries++) {
        for (let i = lengths.length - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1));
          [lengths[i], lengths[j]] = [lengths[j], lengths[i]];
        }
      }
      if (isMonotonic(lengths)) {
        const mid = Math.floor(lengths.length / 2);
        for (let i = 0; i < lengths.length; i++) {
          if (lengths[i] !== lengths[mid]) { [lengths[i], lengths[mid]] = [lengths[mid], lengths[i]]; break; }
        }
      }
    }
    const audibleCount = stack.plates.filter((p) => p.audible(stack.anySolo())).length;
    const steps: SeqStep[] = [];
    let startBeat = 0, prevPlate: number | undefined, prevTh: number | undefined;
    for (let i = 0; i < count; i++) {
      let avoid = prevPlate;
      if (i === count - 1 && audibleCount > 2 && steps[0]) avoid = prevPlate;
      let spot = pickTeleportSpot(rnd, this.R, avoid, prevTh);
      if (i === count - 1 && audibleCount > 2 && steps[0] && spot.plate.index === steps[0].plate) {
        const alt = pickTeleportSpot(rnd, this.R, steps[0].plate, prevTh);
        if (alt.plate.index !== prevPlate) spot = alt;
      }
      steps.push({ plate: spot.plate.index, pos: spot.pos, fwd: spot.fwd, beats: lengths[i], startBeat });
      startBeat += lengths[i];
      prevPlate = spot.plate.index;
      prevTh = spot.th;
    }
    this.seqSteps = steps;
    this.seqTotalBeats = startBeat;
    return steps;
  },

  engageSeq(regenerate = false): SeqStep[] {
    if (regenerate || !this.seqSteps.length) this.generateSeq();
    const t = this.clock();
    const b0 = engine.playing ? engine.horizonBeat() : 0;
    this.on = true;
    this.autopilot = false;
    this.seqOn = true;
    this.savedSeqOn = true;
    this.vel = [0, 0, 0];
    this.keys.clear();
    this.blend = null;
    this.prevAp = null;
    this.prevSeqAnchor = null;
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.cursor = null;
    this.tNow = t;
    this.seqAnchor = { b0, phase0: 0, speed: this.thrust };
    this.lastSeqPhase = 0;
    this.seqSkipFirstGlide = true;
    const ev = this.seqEvalAtBeat(b0, false, false);
    this.pos = ev.pos.slice();
    this.fwdSmooth = ev.fwd.slice();
    this.yaw = Math.atan2(ev.fwd[2], ev.fwd[0]);
    this.pitch = clamp(Math.asin(clamp(ev.fwd[1], -1, 1)), -1.45, 1.45);
    this.seqCur = { index: ev.stepIndex, progress: ev.stepProgress, gliding: ev.gliding };
    this.lastSeqStepIdx = ev.stepIndex;
    this.seqTrackCut = false;
    if (engine.playing) {
      this.histPush('seq');
      this.recordSample(t, undefined, true);
    }
    this.updateNear();
    return this.seqSteps;
  },

  rerollSeq(): SeqStep[] { return this.engageSeq(true); },

  disengageSeq(): void {
    if (!this.seqOn) return;
    const t = this.clock();
    const f = this.pose().fwd;
    this.seqOn = false;
    this.savedSeqOn = false;
    this.vel = [0, 0, 0];
    this.yaw = Math.atan2(f[2], f[0]);
    this.pitch = clamp(Math.asin(clamp(f[1], -1, 1)), -1.45, 1.45);
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.seqCur = null;
    this.lastSeqStepIdx = -1;
    this.seqTrackCut = false;
    this.cursor = null;
    this.tNow = t;
    if (engine.playing) {
      this.histPush('manual');
      this.recordSample(t);
    }
    this.updateNear();
  },

  setSeqTransition(mode: SeqTransition): void {
    if (this.seqTransition === mode) return;
    this.seqTransition = mode;
    if (engine.playing && this.on && this.seqOn) {
      this.cursor = null;
      this.histPush('seq');
    }
  },
  setSeqGlide(v: number): void {
    const next = clamp(v, 0.1, 1);
    if (this.seqGlide === next) return;
    this.seqGlide = next;
    if (engine.playing && this.on && this.seqOn && this.seqTransition === 'glide') {
      this.cursor = null;
      this.histPush('seq');
    }
  },
  toggleSeqTransition(): SeqTransition {
    const next: SeqTransition = this.seqTransition === 'jump' ? 'glide' : 'jump';
    this.setSeqTransition(next);
    return next;
  },
  reanchorSeq(speed: number): void {
    const b0 = engine.playing ? engine.horizonBeat() : 0;
    const phase0 = this.seqPhaseAtBeat(b0);
    if (!engine.playing) {
      this.prevSeqAnchor = null;
    } else if (this.seqAnchor.b0 <= engine.songBeat(engine.visualTime())) {
      this.prevSeqAnchor = { ...this.seqAnchor };
    }
    this.seqAnchor = { b0, phase0, speed };
    if (engine.playing) this.histPush('seq');
  },

  // ------------------------------------------------------------ flight history
  histStart(): void {
    const t = this.clock();
    this.hist = [this.historyEntry(t)];
    this.track = [];
    this.knots = [];
    this.recordSample(t, this.hist[0].pose);
  },
  copyBlend(): Blend | null { return this.blend ? { from: this.blend.from.slice(), t0: this.blend.t0, dur: this.blend.dur } : null; },
  historyEntry(t0: number, listenerT0 = t0): HistSeg {
    const mode = this.mode();
    return { t0, listenerT0, active: this.on, mode,
      ap: { ...this.ap }, blend: this.copyBlend(),
      pose: copyPose(this.on ? this.pose() : engine.listenerPose(view.orbitPose)),
      seq: mode === 'seq' && this.seqSteps.length ? this.seqSnapshot() : null };
  },
  /** Record a change in how the ship flies. Dated at the scheduling horizon: the
   *  live scheduler has already scheduled up to there with the previous mode. */
  histPush(mode: FlightMode): void {
    if (!engine.playing) return;
    const t = engine.horizon();
    if (engine.beatAt(t) > REPLAY_BEATS) return;
    const seg = this.historyEntry(t, this.clock());
    seg.mode = mode;
    this.hist.push(seg);
  },
  recordSample(t: number, pose?: Pose, cut = false): void {
    if (engine.beatAt(t) > REPLAY_BEATS) return;
    const tr = this.track;
    if (tr.length && t < tr[tr.length - 1].t) return;
    const sample: TrackSample = { t, ...(cut ? { cut: true } : {}), ...copyPose(pose ?? (this.on ? this.pose() : engine.listenerPose(view.orbitPose))) };
    if (tr.length && t === tr[tr.length - 1].t && !cut) tr[tr.length - 1] = sample;
    else tr.push(sample);
  },
  /** Live: decide the ship's path over a scheduling window (linear between its ends,
   *  each end predicted once and shared with the neighbouring window) and record it. */
  prepareWindow(E: FlightEngine, Ba: number, Bb: number): void {
    const ta = E.timeAtBeat(Ba), tb = E.timeAtBeat(Bb);
    if (this.seqOn && this.seqSteps.length) {
      const posA = this.seqPosAt(ta, false);
      const posB = this.seqPosAt(tb, true);
      E.shipWin = { ta, tb, posA, posB };
      E.sensorCursor = { t: tb, pos: posB };
      return;
    }
    const cur = E.sensorCursor;
    const posA = cur && Math.abs(cur.t - ta) < 1e-9 ? cur.pos : this.predict(ta);
    const posB = this.predict(tb);
    E.shipWin = { ta, tb, posA, posB };
    E.sensorCursor = { t: tb, pos: posB };
    if (Ba <= REPLAY_BEATS) {
      const k = this.knots, interval = this.hist.length - 1, last = k[k.length - 1];
      if (!last || last.t < ta - 1e-9 || last.interval !== interval) k.push({ t: ta, pos: posA, interval });
      k.push({ t: tb, pos: posB, interval });
    }
  },
  /** Live ship position as the scheduler sees it. */
  liveShipAt(t: number, before = false): number[] {
    if (this.seqOn && this.seqSteps.length) return this.seqPosAt(t, before);
    const w = engine.shipWin;
    if (w && t >= w.ta - 1e-9 && t <= w.tb + 1e-9) {
      const f = w.tb > w.ta ? (t - w.ta) / (w.tb - w.ta) : 0;
      return lerp3(w.posA, w.posB, clamp(f, 0, 1));
    }
    return this.predict(t);
  },
  pathPos(t: number): number[] { return this.pathAtTau(this.tau(t)); },
  pathAtTau(tau: number): number[] {
    const [x0, x1] = this.span();
    const u = 0.5 - 0.5 * Math.cos((TAU * tau) / this.PERIOD);
    const x = lerp(x0, x1, u);
    const L = this.lane(x);
    const r = L.mid + L.half * 0.85 * Math.sin((TAU * tau) / 23);
    const th = stack.HEAD + 0.45 + 0.42 * Math.sin((TAU * tau) / 41);
    return [x, r * Math.sin(th), -r * Math.cos(th)];
  },
  /** Path phase at which the ship sits in the first plate's field. */
  startTau(): number {
    const [x0, x1] = this.span();
    const X = Math.min(...stack.plates.map((p) => view.plateX(p)));
    const u = clamp((X - x0) / (x1 - x0), 0, 1);
    return (this.PERIOD / TAU) * Math.acos(1 - 2 * u);
  },
  reanchor(speed: number): void {
    // change speed from the scheduling horizon on (already-scheduled grains used the old one)
    const t = engine.playing ? engine.horizon() : this.clock();
    const tau0 = this.tau(t);
    this.prevAp = Object.assign({}, this.ap);
    this.ap = { t0: t, tau0, speed };
    this.histPush('auto');
  },

  /** Ship position at clock time t (exact on seq/autopilot, extrapolated by hand). */
  predict(t: number): number[] {
    if (this.seqOn && this.seqSteps.length) return this.seqPosAt(t);
    if (this.autopilot) return this.apPos(t);
    const dt = Math.max(-0.5, t - this.tNow);
    if (dt <= 0) return [this.pos[0] + this.vel[0] * dt, this.pos[1] + this.vel[1] * dt, this.pos[2] + this.vel[2] * dt];
    const { a, k } = this.manualAccel();
    return advance(this.pos, this.vel, a, k, dt).pos;
  },

  // ------------------------------------------------------------ control
  /** Take off. Resumes where the ship was when it last landed (position, heading,
   *  mode, autopilot phase) unless `fresh`, which starts the path at the first plate. */
  enter(fresh = false): void {
    this.on = true;
    this.prevAp = null;
    this.prevSeqAnchor = null;
    this.blend = null;
    this.cursor = null;
    this.keys.clear();
    const t = this.clock();
    const s = fresh ? null : this.saved;
    if (!fresh && this.savedSeqOn && this.seqSteps.length) {
      this.seqOn = true;
      this.autopilot = false;
      const b0 = engine.playing ? engine.horizonBeat() : 0;
      this.seqAnchor = { b0, phase0: this.lastSeqPhase || 0, speed: this.thrust };
      this.lookYaw = s?.lookYaw ?? 0; this.lookPitch = s?.lookPitch ?? 0;
      this.vel = [0, 0, 0];
      const ev = this.seqEvalAtBeat(b0, false, false);
      this.pos = ev.pos.slice();
      this.fwdSmooth = ev.fwd.slice();
      this.seqCur = { index: ev.stepIndex, progress: ev.stepProgress, gliding: ev.gliding };
      this.lastSeqStepIdx = ev.stepIndex;
      this.tNow = t;
    } else if (s) {
      this.seqOn = false;
      this.savedSeqOn = false;
      this.seqCur = null;
      this.autopilot = s.autopilot;
      this.ap = { t0: t, tau0: s.tau, speed: this.thrust };
      this.lastTau = s.tau;
      this.lookYaw = s.lookYaw; this.lookPitch = s.lookPitch;
      this.yaw = s.yaw; this.pitch = s.pitch;
      this.vel = [0, 0, 0];
      this.fwdSmooth = s.fwd.slice();
      this.pos = this.autopilot ? this.apPos(t) : s.pos.slice();
      this.tNow = t;
    } else {
      this.seqOn = false;
      this.savedSeqOn = false;
      this.seqCur = null;
      this.autopilot = true;
      this.ap = { t0: t, tau0: this.startTau(), speed: this.thrust };
      this.lastTau = this.ap.tau0;
      this.lookYaw = this.lookPitch = 0;
      this.pos = this.apPos(t); // on the path immediately, not at the default spot until the next frame
      this.fwdSmooth = this.pathHeading(t);
    }
    this.tNow = t;
    if (engine.playing) this.histPush(this.mode());
  },
  /** Everything needed to pick the flight up again later (also saved in projects). */
  flightState(): FlightState {
    // the path phase at the moment you're seeing, so take-off resumes exactly there
    const t = engine.playing ? engine.visualTime() : this.clock();
    return { pos: this.pos.slice(), autopilot: this.autopilot, tau: this.tau(t), yaw: this.yaw, pitch: this.pitch,
      lookYaw: this.lookYaw, lookPitch: this.lookPitch, fwd: this.heading().slice() };
  },
  /** Heading along the path, with pitch flattened so turnarounds don't stare at the floor. */
  pathHeading(t: number): number[] {
    const a = this.apPos(t), b = this.apPos(t + 0.6);
    const d = [b[0] - a[0], (b[1] - a[1]) * 0.35, b[2] - a[2]];
    return Math.hypot(d[0], d[1], d[2]) > 1e-5 ? norm(d) : this.fwdSmooth;
  },
  exit(): void {
    if (this.on) {
      this.saved = this.flightState(); // land: remember where we were
      this.savedSeqOn = this.seqOn;
      if (this.seqOn) {
        const phase = this.currentSeqPhase();
        this.lastSeqPhase = phase;
        this.seqAnchor = { b0: 0, phase0: phase, speed: this.thrust };
        this.prevSeqAnchor = null;
      }
    }
    this.on = false; this.seqOn = false; this.keys.clear(); this.cursor = null;
    if (engine.playing) this.histPush(this.mode());
  },

  /** Teleport to a random place inside an audible belt, hovering in manual mode. */
  teleport(): TeleportResult {
    const spot = pickTeleportSpot(Math.random, this.R);
    const t = this.clock();
    this.on = true;
    this.autopilot = false;
    this.seqOn = false;
    this.savedSeqOn = false;
    this.seqCur = null;
    this.lastSeqStepIdx = -1;
    this.pos = spot.pos;
    this.vel = [0, 0, 0];
    this.yaw = Math.atan2(spot.fwd[2], spot.fwd[0]);
    this.pitch = clamp(Math.asin(clamp(spot.fwd[1], -1, 1)), -1.45, 1.45);
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.fwdSmooth = spot.fwd.slice();
    this.blend = null;
    this.prevAp = null;
    this.keys.clear();
    this.cursor = null;
    this.tNow = t;
    if (engine.playing) {
      this.histPush('manual');
      this.recordSample(t, undefined, true);
    }
    this.updateNear();
    return { plate: spot.plate, dx: spot.dx, r: spot.r, th: spot.th };
  },

  /** Take the stick: keep the current pose and velocity. */
  takeManual(): void {
    if (!this.autopilot && !this.seqOn) return;
    const t = this.clock();
    if (this.seqOn) {
      const B = engine.playing ? engine.beatAt(t) : 0;
      const ev = this.seqSteps.length ? this.seqEvalAtBeat(B, false, false) : null;
      const a = ev ? ev.pos : this.pos.slice();
      const b = (this.seqSteps.length && ev?.gliding && engine.playing) ? this.seqPosAt(t + 0.05) : a;
      this.pos = a.slice();
      this.vel = ev?.gliding && engine.playing ? [(b[0] - a[0]) / 0.05, (b[1] - a[1]) / 0.05, (b[2] - a[2]) / 0.05] : [0, 0, 0];
      const f = this.pose().fwd;
      this.yaw = Math.atan2(f[2], f[0]);
      this.pitch = clamp(Math.asin(clamp(f[1], -1, 1)), -1.45, 1.45);
      this.lookYaw = this.lookPitch = 0;
      this.seqOn = false;
      this.savedSeqOn = false;
      this.seqCur = null;
      this.lastSeqStepIdx = -1;
      this.tNow = t;
      this.cursor = null;
      if (engine.playing) {
        this.histPush('manual');
        this.recordSample(t);
      }
      this.updateNear();
      return;
    }
    const a = this.apPos(t), b = this.apPos(t + 0.05);
    this.pos = a;
    this.vel = [(b[0] - a[0]) / 0.05, (b[1] - a[1]) / 0.05, (b[2] - a[2]) / 0.05];
    const f = this.pose().fwd;
    this.yaw = Math.atan2(f[2], f[0]);
    this.pitch = Math.asin(clamp(f[1], -1, 1));
    this.lookYaw = this.lookPitch = 0;
    this.autopilot = false;
    this.tNow = t;
    this.cursor = null;
    this.histPush('manual');
    if (engine.playing) this.recordSample(t);
  },
  engageAutopilot(): void {
    if (this.autopilot) return;
    this.seqOn = false;
    this.savedSeqOn = false;
    this.seqCur = null;
    this.lastSeqStepIdx = -1;
    // pick up the path at the ship's axial position, keeping its direction of
    // travel, and ease in from the current pose instead of jumping onto the path
    const t = this.clock();
    const [x0, x1] = this.span();
    const u = clamp((this.pos[0] - x0) / (x1 - x0), 0, 1);
    const up = (this.PERIOD / TAU) * Math.acos(1 - 2 * u);   // ascending half (+x)
    const tau0 = this.vel[0] < 0 ? this.PERIOD - up : up;     // descending half (−x)
    this.ap = { t0: t, tau0, speed: this.thrust };
    this.prevAp = null;
    this.blend = { from: this.pos.slice(), t0: t, dur: 1.2 };
    this.fwdSmooth = this.heading();
    this.autopilot = true;
    this.cursor = null;
    this.histPush('auto');
  },
  setThrust(v: number): void {
    const next = clamp(v, 0.05, 3);
    this.thrust = next;
    if (this.on && this.autopilot) this.reanchor(next);
    else if (this.on && this.seqOn) this.reanchorSeq(next);
  },
  look(dx: number, dy: number): void {
    if (this.autopilot || this.seqOn) {
      this.lookYaw += dx;
      this.lookPitch = clamp(this.lookPitch + dy, -1.3, 1.3);
    } else {
      this.yaw += dx;
      this.pitch = clamp(this.pitch + dy, -1.45, 1.45);
    }
  },

  heading(): number[] {
    if (this.autopilot || this.seqOn) return this.fwdSmooth;
    const cp = Math.cos(this.pitch);
    return [cp * Math.cos(this.yaw), Math.sin(this.pitch), cp * Math.sin(this.yaw)];
  },

  /** The clock switches between wall time (stopped) and audio time (playing):
   *  keep the autopilot and sequencer continuous across the switch. */
  clockChanged(): void {
    const t = this.clock();
    this.ap = { t0: t, tau0: this.lastTau || 0, speed: this.ap.speed };
    this.prevAp = null;
    this.seqAnchor = { b0: 0, phase0: this.lastSeqPhase || 0, speed: this.thrust };
    this.prevSeqAnchor = null;
    if (this.blend) this.blend = null;
    this.tNow = t;
    this.cursor = null;
    if (engine.playing) this.histStart(); // a new PLAY: start recording the flight
    else {
      // A transport pause must not export a different coast on every click.
      this.vel.fill(0);
      this.keys.clear();
    }
  },

  /** Shared thrust and damping for live integration and lookahead prediction. */
  manualAccel(): { a: number[]; k: number } {
    const keys = this.keys, f = this.heading();
    const right = norm(cross(f, [0, 1, 0])), up = cross(right, f);
    const ax = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0);
    const st = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0);
    const vt = (keys.has('e') ? 1 : 0) - (keys.has('q') ? 1 : 0);
    const acc = 1.6 * this.thrust * (keys.has('shift') ? 3 : 1);
    return { a: f.map((v, i) => (v * ax + right[i] * st + up[i] * vt) * acc), k: keys.has('x') ? 9 : 1.4 };
  },

  /** Per frame: integrate manual physics on the clock, update the view pose. */
  update(tv?: number): void {
    const t = this.clock();
    this.lastTau = this.tau(t);
    const dt = Math.max(0, t - this.tNow);
    this.tNow = t;
    if (this.seqOn && this.seqSteps.length) {
      const B = engine.playing ? engine.songBeat(tv ?? t) : 0;
      const phase = this.seqPhaseAtBeat(B);
      this.lastSeqPhase = phase;
      if (this.seqSkipFirstGlide && phase >= this.seqSteps[0].beats) {
        this.seqSkipFirstGlide = false;
      }
      const ev = this.seqEvalAtBeat(B, false, false);
      if (this.lastSeqStepIdx !== -1 && ev.stepIndex !== this.lastSeqStepIdx && this.seqTransition === 'jump') {
        this.seqTrackCut = true;
      }
      this.lastSeqStepIdx = ev.stepIndex;
      this.pos = ev.pos;
      this.fwdSmooth = ev.fwd;
      this.seqCur = { index: ev.stepIndex, progress: ev.stepProgress, gliding: ev.gliding };
    } else if (this.autopilot) {
      // pose for what is audible now; heading follows the path, smoothed
      this.pos = this.apPos(tv || t);
      const n = this.pathHeading(tv || t);
      const a = 1 - Math.exp(-3 * dt); // same smoothing at any frame rate
      this.fwdSmooth = norm(lerp3(this.fwdSmooth, n, a));
    } else {
      const { a, k } = this.manualAccel();
      const next = advance(this.pos, this.vel, a, k, dt);
      this.pos = next.pos;
      this.vel = next.vel;
    }
    this.updateNear();
  },

  /** Camera pose for the renderer and the listener. */
  pose(): ShipPose {
    let f = this.heading();
    if ((this.autopilot || this.seqOn) && (this.lookYaw || this.lookPitch)) {
      const yaw = Math.atan2(f[2], f[0]) + this.lookYaw;
      const pitch = clamp(Math.asin(clamp(f[1], -1, 1)) + this.lookPitch, -1.45, 1.45);
      const cp = Math.cos(pitch);
      f = [cp * Math.cos(yaw), Math.sin(pitch), cp * Math.sin(yaw)];
    }
    const right = norm(cross(f, [0, 1, 0]));
    const up = cross(right, f);
    return { pos: this.pos.slice(), fwd: f, right, up };
  },

  speed(): number {
    if (this.seqOn && this.seqSteps.length) {
      if (this.paused() || this.seqTransition === 'jump') return 0;
      const t = this.clock(), a = this.seqPosAt(t), b = this.seqPosAt(t + 0.05);
      return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.05;
    }
    if (!this.autopilot) return Math.hypot(this.vel[0], this.vel[1], this.vel[2]);
    const t = this.clock(), a = this.apPos(t), b = this.apPos(t + 0.05);
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.05;
  },

  /** Gain for a fixed-head grain: 1 / (1 + (d / falloff)²), d = ship → where the
   *  grain sounds. With falloff 0.32: 0.2 u → 0.72, 0.75 u → 0.15, 2 u → 0.025. */
  proximityAt(s: number[], p: Plate, c: Chip, headAngle: number, falloff: number, X = view.plateX(p)): number {
    const d = Math.hypot(s[0] - X, s[1] - c.radius * Math.sin(headAngle), s[2] + c.radius * Math.cos(headAngle));
    const q = d / falloff;
    return 1 / (1 + q * q);
  },
  proximity(p: Plate, c: Chip, t: number, headAngle: number): number { return this.proximityAt(this.predict(t), p, c, headAngle, this.falloff); },

  /** Live flight parameters for the engine. */
  liveCtx(): FlightCtx {
    return {
      shipAt: (t: number, before = false) => this.liveShipAt(t, before),
      headMix: this.headMix, falloff: this.falloff, R: this.R,
      sensorGain: this.sensorGain, useChance: this.useChance,
      ...(this.seqOn && this.seqSteps.length ? { knotsIn: (a: number, b: number) => this.seqKnotsIn(a, b) } : {}),
    };
  },

  /** LOOP (the default) freezes the current ship pose, whether playing or stopped.
   *  AS PLAYED renders what PLAY plays from bar 1:
   *  - Autopilot, stopped: the paused path resumes when PLAY starts the song.
   *  - Autopilot, playing: the path as it has run since this PLAY.
   *  - By hand: the ship where it is (coasting to a stop if still drifting). */
  exportCtx(mode: 'loop' | 'tail' = 'tail'): ExportFlightCtx | null {
    const E = engine;
    const xs = stack.plates.map((p) => view.plateX(p));
    const bh = view.beltHalf();
    const shape = view.extrudeShape;
    const chipX = (p: Plate, c: Chip) => xs[p.index] + (bh > 0 ? view.chipDepthNorm(p, c, shape) * bh : 0);
    const base = { headMix: this.headMix, falloff: this.falloff, R: this.R, sensorGain: this.sensorGain,
      useChance: this.useChance, plateX: (p: Plate) => xs[p.index], beltHalf: bh, chipX };
    if (!this.on && !(mode === 'tail' && E.playing && this.hist.some((s) => s.active))) return null;
    if (mode === 'loop') {
      if (this.seqOn && this.seqSteps.length) {
        const startPhase = E.playing ? this.seqPhaseAtBeat(E.songBeat(E.visualTime())) : this.seqAnchor.phase0;
        const snap = this.seqSnapshot();
        snap.anchor = { b0: 0, phase0: startPhase, speed: this.thrust };
        snap.prevAnchor = null;
        snap.skipFirstGlide = false;
        const bps = E.bpm / 60;
        const shipAt = (tOff: number, before = false) =>
          evalSeq(snap, seqPhaseFromAnchor(snap.anchor, null, tOff * bps), before).pos;
        const poseAt = (tOff: number, before = false): Pose => {
          const ev = evalSeq(snap, seqPhaseFromAnchor(snap.anchor, null, tOff * bps), before);
          return poseFromPosFwd(ev.pos, ev.fwd);
        };
        const knotsIn = (a: number, b: number) =>
          seqKnotsInBeats(snap, a * bps, b * bps).map((B) => B / bps);
        return Object.assign(base, { moving: true, shipAt, poseAt, knotsIn, where: 'along the teleport sequence' });
      }
      const current = this.pose();
      const pose: Pose = { pos: current.pos.slice(), fwd: current.fwd.slice(), up: current.up.slice() };
      return Object.assign(base, { moving: false, shipAt: () => pose.pos, poseAt: () => pose, where: 'at the captured ship position' });
    }
    const lookYaw = (this.autopilot || this.seqOn) ? this.lookYaw : 0, lookPitch = (this.autopilot || this.seqOn) ? this.lookPitch : 0;
    const fallbackFwd = this.fwdSmooth.slice();
    const pathAtTau = this.capturePath();
    const frameAt = (a: number[], b: number[]): Pose => {
      let f = [b[0] - a[0], (b[1] - a[1]) * 0.35, b[2] - a[2]];
      f = Math.hypot(f[0], f[1], f[2]) > 1e-5 ? norm(f) : fallbackFwd.slice();
      if (lookYaw || lookPitch) {
        const yaw = Math.atan2(f[2], f[0]) + lookYaw;
        const pitch = clamp(Math.asin(clamp(f[1], -1, 1)) + lookPitch, -1.45, 1.45);
        const cp = Math.cos(pitch);
        f = [cp * Math.cos(yaw), Math.sin(pitch), cp * Math.sin(yaw)];
      }
      const right = norm(cross(f, [0, 1, 0]));
      return { pos: a, fwd: f, up: cross(right, f) };
    };
    if (E.playing) {
      // No callback below reads flight, engine, view, or a live history array.
      const hist: HistSeg[] = this.hist.map((s) => ({ ...s, ap: { ...s.ap },
        blend: s.blend ? { ...s.blend, from: s.blend.from.slice() } : null, pose: copyPose(s.pose),
        seq: s.seq ? copySeqSnap(s.seq) : null }));
      if (!hist.length) hist.push(this.historyEntry(E.timeAtBeat(0)));
      const clockCopy = E.clock.map((s) => ({ ...s }));
      const beatAtLive = (t: number) => beatAtClock(clockCopy, t);
      const timeAtBeatLive = (B: number) => timeAtBeatClock(clockCopy, B);
      const track = this.track.map((s) => ({ t: s.t, ...(s.cut ? { cut: true } : {}), ...copyPose(s) }));
      const knots = this.knots.map((k) => ({ ...k, pos: k.pos.slice() }));
      const t0 = E.timeAtBeat(0), capturedAt = E.ctx!.currentTime;
      const pos = this.pos.slice(), vel = this.vel.slice(), now = this.tNow;
      const { a, k } = this.manualAccel();
      const listenerOn = this.on, listenerMode = this.mode(), listenerAuto = this.autopilot;
      const listenerSeq = listenerMode === 'seq' && this.seqSteps.length ? this.seqSnapshot() : null;
      const listenerSeg = this.historyEntry(capturedAt);
      const listenerPrevious = this.prevAp ? { ...listenerSeg, ap: { ...this.prevAp } } : null;
      const listenerDelay = Math.max(0, capturedAt - E.visualTime());
      // Scheduled lookahead remains authoritative. Continue from its last point,
      // not a newer input's independently predicted position at the same time.
      let continuation: Knot | undefined;
      for (let i = knots.length - 1; i >= 0; i--) {
        const knot = knots[i];
        if (knot.t >= capturedAt && knot.t >= hist[hist.length - 1].t0 &&
          (knot.interval === undefined || knot.interval === hist.length - 1)) {
          continuation = knot;
          break;
        }
      }
      const continuationVelocity = continuation
        ? advance(pos, vel, a, k, Math.max(0, continuation.t - now)).vel : vel;
      const liveT = (tOff: number) => t0 + tOff;
      const segIndex = (t: number, before = false) => {
        let lo = 0, hi = hist.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (hist[mid].t0 < t || (!before && hist[mid].t0 === t)) lo = mid + 1; else hi = mid; }
        return Math.max(0, lo - 1);
      };
      const apPos = (s: HistSeg, t: number) => {
        const raw = pathAtTau(s.ap.tau0 + s.ap.speed * (t - s.ap.t0));
        if (!s.blend) return raw;
        const f = clamp((t - s.blend.t0) / s.blend.dur, 0, 1);
        return lerp3(s.blend.from, raw, f * f * (3 - 2 * f));
      };
      const listenerPathAt = (t: number) => apPos(listenerPrevious && t < listenerSeg.ap.t0 ? listenerPrevious : listenerSeg, t);
      // Listener frames have their own actual clock. A scheduler-only transition
      // must not rewind them to the pose captured at the earlier control click.
      const sampledPose = (t: number, before = false): Pose => {
        let lo = 0, hi = track.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (track[mid].t < t || (!before && track[mid].t === t)) lo = mid + 1; else hi = mid; }
        const left = track[lo - 1], right = track[lo];
        if (!left) return copyPose(track[0] ?? hist[0].pose);
        if (!right || right.cut) return copyPose(left);
        const f = (t - left.t) / (right.t - left.t);
        return { pos: lerp3(left.pos, right.pos, f), fwd: left.fwd.slice(), up: left.up.slice() };
      };
      const listenerAtCapture = sampledPose(capturedAt);
      const listenerPathOrigin = listenerPathAt(capturedAt - listenerDelay);
      const shipAtLive = (t: number, before = false): number[] => {
        const si = segIndex(t, before), seg = hist[si], end = hist[si + 1]?.t0 ?? Infinity;
        if (!seg.active) return sampledPose(t, before).pos;
        if (seg.mode === 'seq' && seg.seq) {
          return evalSeq(seg.seq, seqPhaseFromAnchor(seg.seq.anchor, seg.seq.prevAnchor, beatAtLive(t)), before).pos;
        }
        // Only interpolate knots in this interval: never bridge a landing/restart.
        let lo = 0, hi = knots.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (knots[mid].t < t || (!before && knots[mid].t === t)) lo = mid + 1; else hi = mid; }
        const left = knots[lo - 1], right = knots[lo];
        if (left && left.t >= seg.t0 && left.t <= end && (left.interval === undefined || left.interval === si)) {
          if (left.t === t) return left.pos.slice();
          if (right && right.t <= end && (right.interval === undefined || right.interval === si)) {
            return lerp3(left.pos, right.pos, (t - left.t) / (right.t - left.t));
          }
        }
        if (seg.mode === 'auto') return apPos(seg, t);
        if (si === hist.length - 1 && t > capturedAt) {
          if (continuation && t >= continuation.t) {
            return advance(continuation.pos, continuationVelocity, a, k, t - continuation.t).pos;
          }
          const dt = Math.max(-0.5, t - now);
          return dt <= 0 ? pos.map((p, i) => p + vel[i] * dt) : advance(pos, vel, a, k, dt).pos;
        }
        return sampledPose(t, before).pos;
      };
      const shipAt = (tOff: number, before = false) => shipAtLive(liveT(tOff), before);
      const poseAt = (tOff: number, before = false): Pose => {
        const t = liveT(tOff);
        if (t <= capturedAt) return sampledPose(t, before);
        const dt = t - capturedAt;
        if (!listenerOn) return copyPose(listenerAtCapture);
        if (listenerMode === 'seq' && listenerSeq) {
          const ev = evalSeq(listenerSeq, seqPhaseFromAnchor(listenerSeq.anchor, listenerSeq.prevAnchor, beatAtLive(t - listenerDelay)), before);
          return poseFromPosFwd(ev.pos, ev.fwd);
        }
        if (!listenerAuto) return { ...copyPose(listenerAtCapture), pos: advance(listenerAtCapture.pos, vel, a, k, dt).pos };
        // The listener follows the audible-time autopilot pose, not sensor knots.
        // Continue from its last actual target so capture cannot introduce a jump.
        const pathT = t - listenerDelay, next = listenerPathAt(pathT);
        const target = frameAt(next, listenerPathAt(pathT + 0.6));
        const fwd = norm(lerp3(listenerAtCapture.fwd, target.fwd, 1 - Math.exp(-3 * dt)));
        const up = cross(norm(cross(fwd, [0, 1, 0])), fwd);
        return { pos: listenerAtCapture.pos.map((p, i) => p + next[i] - listenerPathOrigin[i]), fwd, up };
      };
      // Include transitions even where no sensor knots were recorded while landed.
      const boundarySet = new Set<number>([...knots.map((k) => k.t), ...hist.map((s) => s.t0)]);
      for (let si = 0; si < hist.length; si++) {
        const seg = hist[si];
        if (!seg.active || seg.mode !== 'seq' || !seg.seq) continue;
        const segEnd = hist[si + 1]?.t0 ?? Infinity;
        const ba = beatAtLive(seg.t0);
        const bb = Number.isFinite(segEnd) ? beatAtLive(segEnd) : beatAtLive(t0) + REPLAY_BEATS;
        for (const B of seqKnotsInBeats(seg.seq, ba, bb)) {
          const kt = timeAtBeatLive(B);
          if (kt > seg.t0 && kt < segEnd) boundarySet.add(kt);
        }
      }
      const boundaries = [...boundarySet].sort((a, b) => a - b);
      const knotsIn = (a: number, b: number) => {
        let lo = 0, hi = boundaries.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (boundaries[mid] <= t0 + a) lo = mid + 1; else hi = mid; }
        const out: number[] = [];
        for (let i = lo; i < boundaries.length && boundaries[i] < t0 + b; i++) out.push(boundaries[i] - t0);
        return out;
      };
      const activeAt = (tOff: number, before = false) => hist[segIndex(liveT(tOff), before)].active;
      const listenerTimeSet = new Set<number>(hist.map((s) => s.listenerT0));
      for (const s of track) if (s.cut) listenerTimeSet.add(s.t);
      if (listenerOn && listenerMode === 'seq' && listenerSeq) {
        const ba = beatAtLive(capturedAt - listenerDelay);
        const bb = ba + REPLAY_BEATS;
        for (const B of seqKnotsInBeats(listenerSeq, ba, bb)) {
          const lt = timeAtBeatLive(B) + listenerDelay;
          if (lt > capturedAt) listenerTimeSet.add(lt);
        }
      }
      const listenerTimes = [...listenerTimeSet].sort((a, b) => a - b);
      const listenerKnotsIn = (a: number, b: number) => listenerTimes.filter((t) => t > t0 + a && t < t0 + b).map((t) => t - t0);
      const listenerActiveAt = (tOff: number, before = false) => {
        const t = liveT(tOff);
        let lo = 0, hi = hist.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (hist[mid].listenerT0 < t || (!before && hist[mid].listenerT0 === t)) lo = mid + 1; else hi = mid; }
        return hist[Math.max(0, lo - 1)].active;
      };
      return Object.assign(base, { moving: true, shipAt, poseAt, activeAt, listenerActiveAt, knotsIn, listenerKnotsIn, where: 'as flown since PLAY', liveT });
    }
    if (this.seqOn && this.seqSteps.length) {
      const snap = this.seqSnapshot();
      snap.anchor = { b0: 0, phase0: this.seqAnchor.phase0, speed: this.thrust };
      snap.prevAnchor = null;
      const bps = E.bpm / 60;
      const shipAt = (tOff: number, before = false) =>
        evalSeq(snap, seqPhaseFromAnchor(snap.anchor, null, tOff * bps), before).pos;
      const poseAt = (tOff: number, before = false): Pose => {
        const ev = evalSeq(snap, seqPhaseFromAnchor(snap.anchor, null, tOff * bps), before);
        return poseFromPosFwd(ev.pos, ev.fwd);
      };
      const knotsIn = (a: number, b: number) =>
        seqKnotsInBeats(snap, a * bps, b * bps).map((B) => B / bps);
      return Object.assign(base, { moving: true, shipAt, poseAt, knotsIn, listenerKnotsIn: knotsIn, where: 'along the teleport sequence' });
    }
    if (this.autopilot) {
      let shipAt: (tOff: number) => number[];
      {
        // paused: on PLAY the path restarts from this phase, bar 1 lands startDelay later
        const tau0 = this.ap.tau0, sp = this.ap.speed, d = E.startDelay;
        shipAt = (tOff: number) => pathAtTau(tau0 + sp * (tOff + d));
      }
      const poseAt = (tOff: number) => frameAt(shipAt(tOff), shipAt(tOff + 0.6));
      return Object.assign(base, { moving: true, shipAt, poseAt, where: 'along the autopilot path' });
    }
    const pose = this.pose();
    const pos = pose.pos.slice();
    const vel = this.vel.slice();
    const k = 1.4, d = E.startDelay;
    const drifting = Math.hypot(vel[0], vel[1], vel[2]) > 1e-3;
    const shipAt = drifting
      ? (tOff: number) => { const g = (1 - Math.exp(-k * (tOff + d))) / k; return [pos[0] + vel[0] * g, pos[1] + vel[1] * g, pos[2] + vel[2] * g]; }
      : () => pos;
    return Object.assign(base, { moving: drifting, shipAt, poseAt: (tOff: number) => ({ pos: shipAt(tOff), fwd: pose.fwd, up: pose.up }), where: 'at the ship\'s position' });
  },

  /** Ship position expressed in a plate's plane. */
  polar(pos: number[], X: number): Polar {
    return { dx: pos[0] - X, r: Math.hypot(pos[1], pos[2]), th: Math.atan2(pos[1], -pos[2]) };
  },

  /** Is the ship near enough to a plate to sense it (with margin)? */
  inRange(p: Plate, P: Polar, margin = 1): boolean {
    const R = this.R * margin;
    return Math.abs(P.dx) <= R + view.beltHalf() && P.r >= Math.max(0.05, p.rIn - R) && P.r <= p.rOut + R;
  },

  /** Nearest plate + flam readout for the HUD. */
  updateNear(): void {
    let best: { p: Plate; dx: number; beltDist: number } | null = null;
    const E = engine;
    const bh = view.beltHalf();
    const px = this.pos[0], py = this.pos[1], pz = this.pos[2];
    const r = Math.hypot(py, pz), th = Math.atan2(py, -pz);
    const rMargin = this.R * 2, dxLim = 1.2 + bh;
    for (const p of stack.plates) {
      if (r < p.rIn - rMargin || r > p.rOut + rMargin) continue;
      const dx = px - view.plateX(p);
      const adx = Math.abs(dx);
      if (adx > dxLim) continue;
      const beltDist = Math.max(0, adx - bh);
      if (!best || beltDist < best.beltDist || (beltDist === best.beltDist && adx < Math.abs(best.dx))) {
        best = { p, dx, beltDist };
      }
    }
    if (!best) { this.near = null; return; }
    const { p, dx } = best;
    const P: Polar = { dx, r, th };
    let dth = Infinity;
    for (const h of p.headAngles()) { const d = wrapPi(th - h); if (Math.abs(d) < Math.abs(dth)) dth = d; }
    const bps = E.bpm / 60;
    const w = p.omega(); // rad per beat
    const flam = (dth / w) / bps;           // ship hit lands this long after the head hit
    const step = p.stepBeats / bps;
    let inSlice = 0;
    const R2 = this.R * this.R;
    for (const c of p.chips) {
      const cdx = px - view.chipX(p, c);
      const cdr = c.radius - r;
      if (cdx * cdx + cdr * cdr < R2) inSlice++;
    }
    this.near = { plate: p, dx, r, th, flamMs: flam * 1000, stepMs: step * 1000,
      inside: this.inRange(p, P), steps: flam / step, inSlice, totalChips: p.chips.length };
  },

  // ------------------------------------------------------------ scheduling
  /** Called by the engine for every window [Ba, Bb) (after the fixed heads). */
  segAt(m: MotionSeg[], B: number): MotionSeg {
    let seg = m[0];
    for (let i = m.length - 1; i >= 0; i--) if (m[i].b0 <= B) { seg = m[i]; break; }
    return seg;
  },
  /** Crossings of plate p's chips past the ship over [sa, sb) under one motion segment. */
  scanPlate(p: Plate, seg: MotionSeg, sa: number, sb: number, posA: number[], posB: number[], R: number, hits: SensorHit[],
    geometry?: Pick<FlightEngine, 'plateX' | 'beltHalf' | 'chipX' | 'restAt'>): void {
    if (sb <= sa) return;
    const X = geometry?.plateX ? geometry.plateX(p) : view.plateX(p);
    const bh = geometry?.beltHalf ? geometry.beltHalf() : view.beltHalf();
    const A = this.polar(posA, X), B = this.polar(posB, X);
    const minDx = A.dx * B.dx <= 0 ? 0 : Math.min(Math.abs(A.dx), Math.abs(B.dx));
    if (minDx > R + bh) return;
    const dy = posB[1] - posA[1], dz = posB[2] - posA[2];
    const d2 = dy * dy + dz * dz;
    const s = d2 === 0 ? 0 : clamp(-(posA[1] * dy + posA[2] * dz) / d2, 0, 1);
    const rMin = Math.hypot(posA[1] + s * dy, posA[2] + s * dz), rMax = Math.max(A.r, B.r);
    if (rMin < 0.05) return; // angle is meaningless on the axis
    if (rMax < Math.max(0.05, p.rIn - R) || rMin > p.rOut + R) return;
    const thB = A.th + wrapPi(B.th - A.th);
    const psiA = seg.phi0 + seg.w * (sa - seg.b0) - A.th;
    const psiB = seg.phi0 + seg.w * (sb - seg.b0) - thB;
    if (psiA === psiB) return;
    const lo = Math.min(psiA, psiB) - 1e-6, hi = Math.max(psiA, psiB) + 1e-6;
    const dpx = posB[0] - posA[0], R2 = R * R;
    for (const c of p.chips) {
      if (c.radius < rMin - R || c.radius > rMax + R) continue;
      const Xc = bh > 0 ? (geometry?.chipX ? geometry.chipX(p, c) : X + view.chipXOffset(p, c)) : X;
      if (bh > 0) {
        const dxA = posA[0] - Xc, dxB = posB[0] - Xc;
        const cMinDx = dxA * dxB <= 0 ? 0 : Math.min(Math.abs(dxA), Math.abs(dxB));
        if (cMinDx > R) continue;
      }
      const target = -c.angle;
      let v = target + TAU * Math.ceil((lo - target) / TAU);
      while (v < hi) {
        const f = (v - psiA) / (psiB - psiA);
        const Bh = Math.round((sa + f * (sb - sa)) * 1e9) / 1e9;
        if (Bh >= sa && Bh < sb) {
          const fs = (Bh - sa) / (sb - sa);
          const sx = posA[0] + dpx * fs;
          const sy = posA[1] + dy * fs;
          const sz = posA[2] + dz * fs;
          const dx = sx - Xc, dr = c.radius - Math.hypot(sy, sz);
          const d2Hit = dx * dx + dr * dr;
          if (d2Hit < R2) {
            const rest = geometry?.restAt ? geometry.restAt(p, Bh) : stack.restAt(p, Bh);
            if (!rest) hits.push({ B: Bh, c, th: A.th + fs * (thB - A.th), d: Math.sqrt(d2Hit) });
          }
        }
        v += TAU;
      }
    }
  },

  schedule(E: FlightEngine, Ba: number, Bb: number, fc: FlightCtx | null): void {
    if (!fc || Bb <= Ba) return;
    const ta = E.timeAtBeat(Ba), tb = E.timeAtBeat(Bb);
    // offline: keep consecutive windows' shared edge identical (live: prepareWindow did)
    let posA: number[], posB: number[];
    if (E.offline) {
      const cur = E.sensorCursor;
      posA = (fc.activeAt || fc.knotsIn) ? fc.shipAt(ta) : cur && Math.abs(cur.t - ta) < 1e-9 ? cur.pos : fc.shipAt(ta);
      posB = fc.shipAt(tb, true);
      E.sensorCursor = { t: tb, pos: posB };
    } else {
      posA = fc.shipAt(ta); posB = fc.shipAt(tb, true);
    }
    // corners of the recorded path inside this window (export replays of hand flight)
    const pathCuts = fc.knotsIn ? fc.knotsIn(ta, tb).map((t) => E.beatAt(t)) : [];
    const plates = E.plates ? E.plates() : stack.plates;
    const anySolo = plates.some((p) => p.solo);
    for (const p of plates) {
      if (E.onlyPlate ? p !== E.onlyPlate : !p.audible(anySolo)) continue;
      // the motion being rendered (an export's own copy offline), split at segment
      // starts so ψ is never interpolated across an angle jump
      const m = E.motions ? E.motions.get(p)! : p.motion; // ! : every plate has an entry
      const cuts = [Ba];
      for (const s of m) if (s.b0 > Ba && s.b0 < Bb) cuts.push(s.b0);
      for (const b of pathCuts) if (b > Ba && b < Bb) cuts.push(b);
      cuts.sort((x, y) => x - y);
      cuts.push(Bb);
      const hits: SensorHit[] = [];
      for (let i = 0; i + 1 < cuts.length; i++) {
        const sa = cuts[i], sb = cuts[i + 1];
        if (sb - sa < 1e-12) continue;
        if (fc.activeAt && !fc.activeAt(E.timeAtBeat((sa + sb) / 2))) continue;
        // ends of each piece: exact path where the context knows it, else window lerp
        const pa = i === 0 ? posA : pathCuts.length ? fc.shipAt(E.timeAtBeat(sa)) : lerp3(posA, posB, (sa - Ba) / (Bb - Ba));
        const pb = i + 2 === cuts.length ? posB : pathCuts.length ? fc.shipAt(E.timeAtBeat(sb), true) : lerp3(posA, posB, (sb - Ba) / (Bb - Ba));
        this.scanPlate(p, this.segAt(m, sa), sa, sb, pa, pb, fc.R, hits, E);
      }
      hits.sort((x, y) => x.B - y.B);
      for (const h of hits) {
        if (fc.activeAt && !fc.activeAt(E.timeAtBeat(h.B))) continue;
        const gain = fc.sensorGain * Math.pow(1 - h.d / fc.R, 1.3);
        E.fire(p, h.c, E.timeAtBeat(h.B), h.th, h.B, gain, { sensor: true, dist: h.d });
        if (!E.offline) this.stats.sensor++;
      }
    }
  },

  // keep the sensor wrap helper available for tests / HUD
  wrapPi,
  // the window cursor lives on the engine (an export's offline engine keeps its own)
  get cursor(): SensorCursor | null { return engine.sensorCursor; },
  set cursor(v: SensorCursor | null) { engine.sensorCursor = v; },
};
