import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flight } from '../src/core/flight.ts';
import { engine } from '../src/core/engine.ts';
import { stack } from '../src/core/stack.ts';
import { view } from '../src/core/view.ts';

function fixture(t) {
  const savedFlight = { ...flight }, savedEngine = { ...engine }, savedView = { ...view }, savedPlates = stack.plates;
  t.after(() => {
    Object.assign(engine, savedEngine); Object.assign(flight, savedFlight);
    Object.assign(view, savedView); stack.plates = savedPlates;
  });
  stack.createDefault();
  Object.assign(engine, { playing: true, ctx: { currentTime: 10 }, clock: [{ t0: 10, b0: 0, bps: 1 }],
    earMode: 'camera', lastScheduled: 0, sensorCursor: null, shipWin: null });
  Object.assign(flight, { on: true, autopilot: false, pos: [0, 0, 0], vel: [0, 0, 0], tNow: 10,
    yaw: 0, pitch: 0, lookYaw: 0, lookPitch: 0, thrust: 3, keys: new Set(), hist: [], track: [], knots: [],
    blend: null, prevAp: null, ap: { t0: 10, tau0: 0, speed: 1 }, fwdSmooth: [1, 0, 0] });
  view.orbitPose = { pos: [8, 2, 1], fwd: [-1, 0, 0], up: [0, 1, 0], right: [0, 0, -1] };
  Object.assign(view, { sep: 1.25, sepTarget: 1.25, extrude: 0, extrudeTarget: 0, extrudeShape: 'belt' });
}

function near(actual, expected, tolerance = 1e-12) {
  for (let i = 0; i < expected.length; i++) assert.ok(Math.abs(actual[i] - expected[i]) < tolerance, `${actual} != ${expected}`);
}

test('manual update and predict share the exact damped trajectory, including boosted and long steps', (t) => {
  fixture(t);
  for (const keys of [['w', 'shift'], [], ['w', 'x'], ['a', 'e']]) for (const dt of [0.1, 0.9]) {
    Object.assign(flight, { pos: [0.3, -0.2, 1], vel: [1, -0.4, 0.2], tNow: 10, keys: new Set(keys) });
    const expected = flight.predict(10 + dt);
    engine.ctx.currentTime = 10 + dt;
    flight.update();
    near(flight.pos, expected);
  }
});

test('exact manual integration is invariant to splitting a frame and handles a zero clock origin', (t) => {
  fixture(t);
  Object.assign(flight, { tNow: 0, vel: [0.2, 0.1, -0.3], keys: new Set(['w', 'shift']) });
  const expected = flight.predict(0.1);
  engine.ctx.currentTime = 0.04; flight.update();
  engine.ctx.currentTime = 0.1; flight.update();
  near(flight.pos, expected);
});

test('off-axis sensor chord pruning is conservative for both outer annulus and chip radii', (t) => {
  fixture(t);
  const p = stack.plates[0], c = { ...p.chips[0], radius: 0.38, angle: 0 };
  p.chips = [c];
  const geometry = { plateX: () => 123, restAt: () => false };
  const seg = { b0: 0, phi0: -0.5, w: 1 }, a = [123, -0.35, -0.38], b = [123, 0.35, -0.38], mid = [123, 0, -0.38];
  for (const [rIn, rOut] of [[0.36, 0.4], [0.1, 0.8]]) {
    Object.assign(p, { rIn, rOut });
    const whole = [], split = [], axis = [];
    flight.scanPlate(p, seg, 0, 1, a, b, 0.06, whole, geometry);
    flight.scanPlate(p, seg, 0, 0.5, a, mid, 0.06, split, geometry);
    flight.scanPlate(p, seg, 0.5, 1, mid, b, 0.06, split, geometry);
    flight.scanPlate(p, seg, 0, 1, [123, -0.35, 0], [123, 0.35, 0], 0.06, axis, geometry);
    assert.deepEqual(whole.map(h => h.B), [0.5]);
    assert.deepEqual(split.map(h => h.B), [0.5]);
    assert.equal(axis.length, 0);
  }
});

test('AS PLAYED callbacks own deep copies of history, listener samples, knots and future geometry', (t) => {
  fixture(t);
  flight.histStart();
  flight.knots = [{ t: 10, pos: [0, 0.38, 0] }, { t: 12, pos: [2, 0.38, 0] }];
  flight.recordSample(11, { pos: [1, 0.38, 0], fwd: [0, 0, 1], up: [0, 1, 0] });
  engine.ctx.currentTime = 12;
  const ctx = flight.exportCtx('tail');
  const read = () => [0, 0.5, 1, 4, 20].map(t => ({ ship: ctx.shipAt(t), pose: ctx.poseAt(t), active: ctx.activeAt(t) }));
  const before = read(), cuts = ctx.knotsIn(-1, 20);
  flight.hist[0].ap.tau0 = 100; flight.hist[0].pose.pos.fill(99);
  flight.knots[0].pos.fill(99); flight.track[0].fwd.fill(99);
  flight.histStart(); flight.enter(true); flight.exit();
  flight.pos.fill(-99); flight.vel.fill(-99); flight.fwdSmooth.fill(-99);
  view.sep = 20; stack.plates[0].rIn = 100; stack.plates[0].x = 100;
  near(ctx.shipAt(0.5), before[1].ship);
  assert.deepEqual(read(), before);
  assert.deepEqual(ctx.knotsIn(-1, 20), cuts);
});

test('autopilot replay retains recorded listener look rather than reconstructing past orientation', (t) => {
  fixture(t);
  flight.autopilot = true;
  flight.histStart();
  flight.recordSample(10.5, { pos: [1, 0, 0], fwd: [0, 0, 1], up: [0, 1, 0] });
  engine.ctx.currentTime = 11;
  const before = flight.exportCtx('tail').poseAt(0.5);
  flight.look(Math.PI, 0.5);
  flight.recordSample(11, flight.pose());
  flight.takeManual();
  const after = flight.exportCtx('tail').poseAt(0.5);
  assert.deepEqual(after, before);
  assert.deepEqual(after.fwd, [0, 0, 1]);
});

test('PLAY history includes landed time, takeoff, landing and restart without retroactive flight', (t) => {
  fixture(t);
  flight.on = false; flight.clockChanged();
  assert.equal(flight.exportCtx('tail'), null);
  engine.ctx.currentTime = 11;
  flight.enter(true);
  const takeoff = flight.hist.at(-1).t0 - 10;
  engine.ctx.currentTime = 12;
  flight.exit();
  const landing = flight.hist.at(-1).t0 - 10;
  const ctx = flight.exportCtx('tail');
  assert.ok(ctx);
  assert.equal(ctx.activeAt(0), false);
  assert.equal(ctx.activeAt(takeoff), true);
  assert.equal(ctx.activeAt(takeoff, true), false);
  assert.equal(ctx.activeAt(landing), false);
  assert.equal(ctx.activeAt(landing, true), true);
  assert.deepEqual(ctx.poseAt(0).pos, view.orbitPose.pos);
  assert.ok(ctx.knotsIn(0, 20).includes(takeoff));
  assert.ok(ctx.knotsIn(0, 20).includes(landing));
  engine.ctx.currentTime = 13; flight.enter(true);
  assert.equal(flight.hist.length, 4);
  assert.equal(ctx.activeAt(20), false, 'captured landing stays landed after a later takeoff');
  assert.equal(flight.exportCtx('tail').activeAt(0), false);
});

test('stopped autopilot next-PLAY prediction and LOOP poses are independent of later stack edits', (t) => {
  fixture(t);
  engine.playing = false; flight.autopilot = true;
  const tail = flight.exportCtx('tail'), loop = flight.exportCtx('loop');
  const tailBefore = [tail.shipAt(0), tail.shipAt(9), tail.poseAt(9)];
  const loopBefore = loop.poseAt(0);
  flight.look(Math.PI, 1); flight.ap.tau0 = 90; flight.pos.fill(100);
  view.sep *= 10; stack.plates[0].rOut += 10;
  assert.deepEqual([tail.shipAt(0), tail.shipAt(9), tail.poseAt(9)], tailBefore);
  assert.deepEqual(loop.poseAt(10), loopBefore);
});

test('recording retains only the exportable first 528 beats without truncating its beginning', (t) => {
  fixture(t);
  flight.histStart();
  flight.recordSample(110);
  const E = { sensorCursor: null, timeAtBeat: B => 10 + B };
  flight.prepareWindow(E, 100, 101);
  const lengths = [flight.track.length, flight.knots.length, flight.hist.length];
  engine.ctx.currentTime = 539;
  flight.recordSample(539); flight.prepareWindow(E, 529, 530); flight.histPush('manual');
  assert.deepEqual([flight.track.length, flight.knots.length, flight.hist.length], lengths);
  assert.equal(flight.track[0].t, 10);
  assert.equal(E.sensorCursor.t, 540);
});

test('restarted path knots retain independent left and right limits at an exact boundary', (t) => {
  fixture(t);
  flight.histStart();
  const E = { sensorCursor: null, timeAtBeat: B => 10 + B };
  flight.prepareWindow(E, 0, 1);
  engine.ctx.currentTime = 11;
  flight.pos = [4, 0, 0];
  flight.histPush('manual');
  E.sensorCursor = null; // Restart clears the scheduler's old shared edge.
  flight.prepareWindow(E, 1, 2);
  engine.ctx.currentTime = 12;
  const ctx = flight.exportCtx('tail');
  assert.deepEqual(ctx.shipAt(1, true), [0, 0, 0]);
  assert.deepEqual(ctx.shipAt(1), [4, 0, 0]);
  assert.deepEqual(ctx.poseAt(1, true).pos, [0, 0, 0]);
  assert.deepEqual(ctx.poseAt(1).pos, [0, 0, 0], 'a sensor restart cannot fabricate a listener frame');
});

test('future scheduling transitions do not suppress actual listener frame samples', (t) => {
  fixture(t);
  flight.histStart();
  engine.lastScheduled = 10.12;
  flight.histPush('manual');
  const turned = { pos: [0, 0, 0], fwd: [0, 0, 1], up: [0, 1, 0] };
  flight.recordSample(10.02, turned);
  flight.recordSample(10.04, turned);
  assert.deepEqual(flight.track.map(s => s.t), [10, 10.02, 10.04]);
  engine.ctx.currentTime = 10.04;
  assert.deepEqual(flight.exportCtx('tail').poseAt(0.03).fwd, turned.fwd);
});

test('captured manual continuation joins the final scheduled knot after an input change', (t) => {
  fixture(t);
  flight.histStart();
  flight.knots = [{ t: 10, pos: [0, 0, 0], interval: 0 }, { t: 10.12, pos: [0.12, 0, 0], interval: 0 }];
  // The previous lookahead used the old velocity. New controls change its future
  // prediction, but may not rewrite the endpoint already scheduled live.
  Object.assign(flight, { pos: [0, 0, 0], vel: [0, 0, 0], keys: new Set(['w', 'shift']) });
  const ctx = flight.exportCtx('tail'), end = 0.12, epsilon = 1e-8;
  near(ctx.shipAt(end), [0.12, 0, 0]);
  near(ctx.shipAt(end + epsilon), ctx.shipAt(end), 1e-7);
  assert.ok(ctx.shipAt(end + 0.1)[0] > 0.12, 'captured acceleration continues beyond the authoritative endpoint');
  flight.keys.clear(); flight.vel.fill(100);
  near(ctx.shipAt(end + epsilon), ctx.shipAt(end), 1e-7);
});

test('actual listener samples do not rewind at a horizon-dated same-mode transition', (t) => {
  fixture(t);
  flight.histStart();
  engine.ctx.currentTime = 10.1; engine.lastScheduled = 10.5;
  flight.histPush('manual');
  const actual = { pos: [4, 0.2, -0.1], fwd: [0, 0, 1], up: [0, 1, 0] };
  flight.recordSample(10.4, actual);
  engine.ctx.currentTime = 10.6;
  const ctx = flight.exportCtx('tail');
  assert.deepEqual(ctx.poseAt(0.5 - 1e-8), actual);
  assert.deepEqual(ctx.poseAt(0.5 + 1e-8), actual);
});

test('listener activity retains every actual transition while sensor activity waits for its horizon', (t) => {
  fixture(t);
  flight.on = false; flight.histStart();
  engine.lastScheduled = 10.5;
  engine.ctx.currentTime = 10.1; flight.enter(true);
  engine.ctx.currentTime = 10.2; flight.exit();
  engine.ctx.currentTime = 10.3; flight.enter(true);
  engine.ctx.currentTime = 10.4;
  const ctx = flight.exportCtx('tail');
  assert.deepEqual([0.05, 0.15, 0.25, 0.35].map(t => ctx.listenerActiveAt(t)), [false, true, false, true]);
  assert.equal(ctx.activeAt(0.4), false);
  assert.equal(ctx.activeAt(0.5, true), false);
  assert.equal(ctx.activeAt(0.5), true);
  near(ctx.listenerKnotsIn(0, 1), [0.1, 0.2, 0.3]);
  assert.deepEqual(ctx.knotsIn(0, 1), [0.5], 'listener-only changes do not subdivide the committed sensor chord');
  const takeoff = flight.hist[1].listenerT0 - 10;
  assert.equal(ctx.listenerActiveAt(takeoff, true), false);
  assert.equal(ctx.listenerActiveAt(takeoff), true);
});

for (const autopilot of [false, true]) test(`captured ${autopilot ? 'auto' : 'manual'} listener continuation is C0 and independent of sensor knots`, (t) => {
  fixture(t);
  Object.assign(flight, { autopilot, lookYaw: 0.7, fwdSmooth: [1, 0, 0], pos: [2, 0.2, -0.3], vel: [0.7, -0.2, 0.1] });
  engine.ctx.outputLatency = 0.2;
  flight.histStart();
  const actual = flight.pose();
  flight.recordSample(10.9, actual);
  flight.recordSample(11, actual);
  flight.knots = [{ t: 10.9, pos: [8, 0, 0], interval: 0 }, { t: 11.12, pos: [9, 0, 0], interval: 0 }];
  engine.ctx.currentTime = 11; flight.tNow = 11;
  const ctx = flight.exportCtx('tail'), capture = 1, epsilon = 1e-8;
  const at = ctx.poseAt(capture), before = ctx.poseAt(capture - epsilon), after = ctx.poseAt(capture + epsilon);
  near(before.pos, at.pos); near(before.fwd, at.fwd);
  near(after.pos, at.pos, 1e-7); near(after.fwd, at.fwd, 1e-7); near(after.up, at.up, 1e-7);
  assert.ok(Math.abs(ctx.shipAt(capture + epsilon)[0] - after.pos[0]) > 1, 'listener does not inherit the older scheduled sensor trajectory');
  const frozenFuture = ctx.poseAt(capture + 0.2);
  flight.look(Math.PI, 1); flight.pos.fill(99); flight.vel.fill(99); flight.ap.tau0 += 90;
  assert.deepEqual(ctx.poseAt(capture + 0.2), frozenFuture);
});

test('captured autopilot listener retains its old anchor until the audible path reaches a pending speed change', (t) => {
  fixture(t);
  Object.assign(flight, { autopilot: true, ap: { t0: 10, tau0: 20, speed: 1 } });
  engine.ctx.outputLatency = 0.2;
  flight.pos = flight.apPos(9.8);
  flight.histStart();
  engine.lastScheduled = 10.5;
  flight.reanchor(3);
  const ctx = flight.exportCtx('tail');
  // Listener path time is export time + PLAY origin - output latency.
  const cases = [[0.1, 19.9], [0.6, 20.4], [0.8, 20.8]];
  const expected = cases.map(([, tau]) => flight.pathAtTau(tau));
  for (let i = 0; i < cases.length; i++) near(ctx.poseAt(cases[i][0]).pos, expected[i]);
  flight.prevAp.speed = 99; flight.ap.speed = 99; flight.ap.tau0 = 90;
  for (let i = 0; i < cases.length; i++) near(ctx.poseAt(cases[i][0]).pos, expected[i]);
});

test('extruded scanPlate slices distinct chip subsets across depth for belt, helix, and strata and stays split-invariant', (t) => {
  fixture(t);
  const p = stack.plates[0];
  Object.assign(p, { x: 0, rIn: 0.4, rOut: 0.8, tracks: 3, steps: 8, dir: 1 });
  const frontChip = { ...p.chips[0], key: 0, track: 0, sector: 0, angle: 0, radius: 0.5, uDepth: 0 };
  const backChip = { ...p.chips[0], key: 2 * 8 + 7, track: 2, sector: 7, angle: 0.5, radius: 0.7, uDepth: 1 };
  p.chips = [frontChip, backChip];
  const seg = { b0: 0, phi0: -0.5, w: 1 };
  view.sep = 1;
  const X = view.plateX(p);

  for (const shape of ['belt', 'helix', 'strata']) {
    view.extrude = 1;
    view.extrudeShape = shape;
    const bh = view.beltHalf();
    assert.ok(bh > 0);
    const r = 0.6;
    const frontHits = [], backHits = [], whole = [], split = [];
    const posFront = [X - bh, 0, -r], posBack = [X + bh, 0, -r];
    flight.scanPlate(p, seg, 0, 1.5, posFront, posFront, 0.2, frontHits);
    flight.scanPlate(p, seg, 0, 1.5, posBack, posBack, 0.2, backHits);
    assert.deepEqual(frontHits.map(h => h.c), [frontChip], `${shape} front slice`);
    assert.deepEqual(backHits.map(h => h.c), [backChip], `${shape} back slice`);

    const mid = [X, 0, -r];
    flight.scanPlate(p, seg, 0, 1.5, posFront, posBack, 0.2, whole);
    flight.scanPlate(p, seg, 0, 0.75, posFront, mid, 0.2, split);
    flight.scanPlate(p, seg, 0.75, 1.5, mid, posBack, 0.2, split);
    assert.deepEqual(split.map(h => h.B), whole.map(h => h.B), `${shape} split invariance`);
  }

  view.extrude = 0;
  const flatHits = [];
  flight.scanPlate(p, seg, 0, 1.5, [X, 0, -0.6], [X, 0, -0.6], 0.2, flatHits);
  assert.deepEqual(flatHits.map(h => h.c), [frontChip, backChip]);
});

test('exportCtx freezes beltHalf and chipX against live view extrusion edits', (t) => {
  fixture(t);
  view.extrude = 0.8; view.extrudeTarget = 0.8; view.extrudeShape = 'strata';
  const p = stack.plates[0];
  const c = { ...p.chips[0], track: 0, sector: 0, uDepth: 0.1 };
  p.chips = [c];
  const expectedX = view.chipX(p, c);
  const expectedBh = view.beltHalf();
  const loop = flight.exportCtx('loop');
  const tail = flight.exportCtx('tail');

  view.extrude = 0; view.extrudeTarget = 0; view.extrudeShape = 'belt'; view.sep = 2.4;
  assert.equal(loop.beltHalf, expectedBh);
  assert.equal(tail.beltHalf, expectedBh);
  assert.equal(loop.chipX(p, c), expectedX);
  assert.equal(tail.chipX(p, c), expectedX);
});

test('flight.teleport lands inside an audible belt, zeroes velocity, switches to manual, and marks a hard replay boundary', (t) => {
  fixture(t);
  view.extrude = 0.75; view.extrudeTarget = 0.75; view.extrudeShape = 'belt';
  flight.on = true; flight.autopilot = true; flight.vel = [2, -1, 0.5];
  flight.histStart();
  const E = { sensorCursor: null, timeAtBeat: B => 10 + B };
  flight.prepareWindow(E, 0, 1);
  const preJumpPos = E.sensorCursor.pos.slice();
  assert.ok(E.sensorCursor);
  engine.sensorCursor = { t: 11, pos: [0, 0, 0] };

  engine.ctx.currentTime = 11;
  const dest = flight.teleport();
  const X = view.plateX(dest.plate);
  const bh = view.beltHalf();
  const r = Math.hypot(flight.pos[1], flight.pos[2]);

  assert.equal(flight.on, true);
  assert.equal(flight.autopilot, false);
  assert.deepEqual(flight.vel, [0, 0, 0]);
  assert.equal(engine.sensorCursor, null);
  assert.ok(Math.abs(dest.dx) <= bh + 1e-9);
  assert.ok(Math.abs(flight.pos[0] - X - dest.dx) < 1e-12);
  assert.ok(r >= Math.max(0.12, dest.plate.rIn) - 1e-9 && r <= dest.plate.rOut + 1e-9);
  assert.equal(flight.near?.inside, true);
  assert.ok(Math.abs(flight.pos[0] - view.plateX(flight.near.plate)) <= bh + 1e-9);

  E.sensorCursor = null;
  flight.prepareWindow(E, 1, 2);
  const ctx = flight.exportCtx('tail');
  near(ctx.shipAt(1, true), preJumpPos);
  near(ctx.shipAt(1), flight.pos);

  // Also works when landed
  flight.on = false;
  const destFromLanded = flight.teleport();
  assert.equal(flight.on, true);
  assert.equal(flight.autopilot, false);
  assert.ok(stack.plates.includes(destFromLanded.plate));
});

test('AS PLAYED replay holds pre-jump pose until teleport and never ramps across the discontinuity', (t) => {
  fixture(t);
  view.extrude = 0.8; view.extrudeTarget = 0.8; view.extrudeShape = 'belt';
  flight.on = true; flight.autopilot = false;
  const prePose = { pos: [0.5, 0.2, -0.4], fwd: [1, 0, 0], up: [0, 1, 0] };
  flight.pos = prePose.pos.slice();
  flight.histStart();
  flight.recordSample(10.5, prePose);

  engine.ctx.currentTime = 11;
  flight.teleport();
  const postPos = flight.pos.slice();
  assert.notDeepEqual(postPos, prePose.pos);

  const ctx = flight.exportCtx('tail');
  near(ctx.poseAt(0.75).pos, prePose.pos);
  near(ctx.poseAt(1 - 1e-6).pos, prePose.pos);
  near(ctx.poseAt(1, true).pos, prePose.pos);
  near(ctx.poseAt(1, false).pos, postPos);
});

test('generateSeq is deterministic, has 6-10 steps, non-monotonic beat lengths in [1,6], and valid belt spots', (t) => {
  fixture(t);
  view.extrude = 0.6; view.extrudeTarget = 0.6;
  const a = flight.generateSeq(1337).map((s) => ({ ...s, pos: s.pos.slice(), fwd: s.fwd.slice() }));
  const b = flight.generateSeq(1337).map((s) => ({ ...s, pos: s.pos.slice(), fwd: s.fwd.slice() }));
  assert.deepEqual(a, b);
  assert.ok(a.length >= 6 && a.length <= 10, `step count ${a.length}`);
  const lengths = a.map((s) => s.beats);
  for (const len of lengths) assert.ok(len >= 1 && len <= 6, `unexpected beat length ${len}`);
  const nonDec = lengths.every((v, i) => i === 0 || v >= lengths[i - 1]);
  const nonInc = lengths.every((v, i) => i === 0 || v <= lengths[i - 1]);
  assert.ok(!(nonDec || nonInc), `lengths must not be monotonic: ${lengths}`);
  const bh = view.beltHalf();
  for (const step of a) {
    const p = stack.plates[step.plate];
    const X = view.plateX(p);
    const r = Math.hypot(step.pos[1], step.pos[2]);
    assert.ok(Math.abs(step.pos[0] - X) <= bh + 1e-9);
    assert.ok(r >= Math.max(0.12, p.rIn) - 1e-9 && r <= p.rOut + 1e-9);
    assert.ok(Math.abs(Math.hypot(...step.fwd) - 1) < 1e-6);
  }
});

test('flight.schedule in JUMP mode produces zero intermediate hits mid-window while GLIDE sweeps intermediate plates', (t) => {
  fixture(t);
  const p0 = stack.plates[0], pMid = stack.plates[3], pFar = stack.plates[6];
  stack.plates.forEach((p) => { p.mute = !(p === p0 || p === pMid || p === pFar); p.chips = []; p.motion = [{ b0: 0, phi0: 0, w: 0 }]; });
  Object.assign(p0, { x: -3, rIn: 0.4, rOut: 0.8 });
  Object.assign(pMid, { x: 0, rIn: 0.4, rOut: 0.8 });
  Object.assign(pFar, { x: 3, rIn: 0.4, rOut: 0.8 });
  // Place chips along the cylindrical path at r = 0.6, angle = 0 (y = 0, z = -0.6)
  // Give pMid non-zero rotation so the stationary chip sweeps past the ship during glide.
  const chipMid = { ...stack.plates[3].dust[0], key: 0, track: 0, sector: 0, angle: 0, radius: 0.6, uDepth: 0.5, fx: null };
  pMid.chips = [chipMid];
  pMid.motion = [{ b0: 0, phi0: -2.8, w: 2 }];

  view.sep = 1; view.extrude = 0;
  Object.assign(flight, {
    on: true, autopilot: false, seqOn: true, R: 0.25, headMix: 0, sensorGain: 1, thrust: 1,
    seqSteps: [
      { plate: 0, pos: [-3, 0, -0.6], fwd: [1, 0, 0], beats: 1, startBeat: 0 },
      { plate: 6, pos: [3, 0, -0.6], fwd: [1, 0, 0], beats: 2, startBeat: 1 },
    ],
    seqTotalBeats: 3,
    seqAnchor: { b0: 0, phase0: 0, speed: 1 },
    prevSeqAnchor: null,
    seqSkipFirstGlide: false,
  });

  const runSchedule = (transition) => {
    flight.seqTransition = transition;
    const fired = [];
    const E = {
      offline: false,
      sensorCursor: null,
      shipWin: null,
      motions: null,
      onlyPlate: null,
      timeAtBeat: (B) => 10 + B,
      beatAt: (tClock) => tClock - 10,
      plates: () => [pMid],
      restAt: () => false,
      fire: (p, c, tFire, _h, B) => fired.push({ p, c, tFire, B }),
    };
    const fc = flight.liveCtx();
    flight.schedule(E, 0, 2, fc);
    return fired;
  };

  const jumpHits = runSchedule('jump');
  assert.equal(jumpHits.length, 0, 'JUMP must never sweep intermediate plates mid-window');

  const glideHits = runSchedule('glide');
  assert.ok(glideHits.length > 0, 'GLIDE must sweep and fire intermediate plates between step 0 and step 1');
  assert.ok(glideHits[0].B >= 1 && glideHits[0].B < 1.8, `expected hit during glide leg, got beat ${glideHits[0].B}`);
});

test('seq JUMP exportCtx(loop) and exportCtx(tail) preserve jump boundaries and freeze immutable snapshots', (t) => {
  fixture(t);
  engine.bpm = 120;
  engine.clock = [{ t0: 10, b0: 0, bps: 2 }]; // 120 BPM => 2 beats/s
  flight.thrust = 1;
  flight.generateSeq(4242);
  flight.engageSeq(false);
  flight.setSeqTransition('jump');
  flight.seqSteps = [
    { plate: 0, pos: [-3, 0, -0.5], fwd: [1, 0, 0], beats: 1, startBeat: 0 },
    { plate: 6, pos: [3, 0, -0.8], fwd: [-1, 0, 0], beats: 2, startBeat: 1 },
  ];
  flight.seqTotalBeats = 3;
  flight.seqAnchor = { b0: 0, phase0: 0, speed: 1 };
  flight.histStart();
  engine.ctx.currentTime = 10;

  const loopCtx = flight.exportCtx('loop');
  const tailCtx = flight.exportCtx('tail');
  assert.equal(loopCtx.moving, true);
  assert.equal(tailCtx.moving, true);
  // At 2 beats/s, step 0->1 boundary is at tOff = 0.5 s (beat 1).
  near(loopCtx.shipAt(0.5, true), [-3, 0, -0.5]);
  near(loopCtx.shipAt(0.5, false), [3, 0, -0.8]);
  near(loopCtx.poseAt(0.5, true).pos, [-3, 0, -0.5]);
  near(loopCtx.poseAt(0.5, false).pos, [3, 0, -0.8]);
  assert.ok(loopCtx.knotsIn(0, 2).some((k) => Math.abs(k - 0.5) < 1e-9));
  assert.ok(tailCtx.knotsIn(0, 2).some((k) => Math.abs(k - 0.5) < 1e-9));

  const snapLoopPos = loopCtx.shipAt(0.6).slice();
  const snapTailPos = tailCtx.shipAt(0.6).slice();
  // Mutating / re-rolling / disengaging live sequencer must not affect frozen contexts.
  flight.rerollSeq();
  flight.disengageSeq();
  flight.pos.fill(99);
  near(loopCtx.shipAt(0.6), snapLoopPos);
  near(tailCtx.shipAt(0.6), snapTailPos);

  // Also test non-zero startPhase in LOOP when playing
  engine.ctx.currentTime = 10.25; // songBeat = 0.5
  flight.engageSeq(false);
  flight.setSeqTransition('jump');
  flight.seqSteps = [
    { plate: 0, pos: [-3, 0, -0.5], fwd: [1, 0, 0], beats: 1, startBeat: 0 },
    { plate: 6, pos: [3, 0, -0.8], fwd: [-1, 0, 0], beats: 2, startBeat: 1 },
  ];
  flight.seqTotalBeats = 3;
  flight.seqAnchor = { b0: 0, phase0: 0, speed: 1 };
  const midLoop = flight.exportCtx('loop');
  near(midLoop.shipAt(0.25, true), [-3, 0, -0.5]);
  near(midLoop.shipAt(0.25, false), [3, 0, -0.8]);

  // Stopped AS PLAYED also predicts along the active sequence
  engine.playing = false;
  flight.engageSeq(false);
  flight.seqSteps = [
    { plate: 0, pos: [-2, 0, -0.5], fwd: [1, 0, 0], beats: 1, startBeat: 0 },
    { plate: 6, pos: [2, 0, -0.7], fwd: [-1, 0, 0], beats: 2, startBeat: 1 },
  ];
  flight.seqTotalBeats = 3;
  flight.seqAnchor = { b0: 0, phase0: 0, speed: 1 };
  const stoppedTail = flight.exportCtx('tail');
  assert.equal(stoppedTail.moving, true);
  near(stoppedTail.shipAt(0.5, true), [-2, 0, -0.5]);
  near(stoppedTail.shipAt(0.5, false), [2, 0, -0.7]);
});

test('seqGlide = 1 glides continuously across long steps without 1.5B cap, preserves C0 boundaries, and supports slow 0.05x speed', (t) => {
  fixture(t);
  engine.bpm = 120;
  engine.clock = [{ t0: 10, b0: 0, bps: 2 }]; // 2 beats/s
  flight.thrust = 1;
  flight.generateSeq(77);
  flight.engageSeq(false);
  flight.setSeqTransition('glide');
  flight.setSeqGlide(1);
  flight.seqSteps = [
    { plate: 0, pos: [-3, 0, -0.5], fwd: [1, 0, 0], beats: 2, startBeat: 0 },
    { plate: 6, pos: [3, 0, -0.5], fwd: [1, 0, 0], beats: 6, startBeat: 2 },
  ];
  flight.seqTotalBeats = 8;
  flight.seqAnchor = { b0: 0, phase0: 0, speed: 1 };
  flight.seqSkipFirstGlide = false;

  // At beat 7.5 (local = 5.5 in a 6-beat step), the old 1.5B cap would have stopped;
  // with seqGlide = 1 it is still mid-glide between -3 and +3.
  const mid = flight.seqEvalAtBeat(7.5);
  assert.equal(mid.stepIndex, 1);
  assert.equal(mid.gliding, true);
  assert.ok(mid.pos[0] > -3 && mid.pos[0] < 3, `expected mid-glide x, got ${mid.pos[0]}`);

  // C0 continuity at the step boundary (beat 2) and end of full-step glide (beat 8)
  near(flight.seqEvalAtBeat(2, true).pos, [-3, 0, -0.5], 1e-9);
  near(flight.seqEvalAtBeat(2, false).pos, [-3, 0, -0.5], 1e-9);
  near(flight.seqEvalAtBeat(8, true).pos, [3, 0, -0.5], 1e-9);
  near(flight.seqEvalAtBeat(8, false).pos, [3, 0, -0.5], 1e-9);

  // LOOP snapshot freezes seqGlide independently of later live edits
  engine.ctx.currentTime = 10; // beat 0
  const loopCtx = flight.exportCtx('loop');
  flight.setSeqGlide(0.2);
  // At tOff = 3.75s (beat 7.5), frozen seqGlide = 1 is still gliding across step 1.
  const frozenX = loopCtx.shipAt(3.75)[0];
  assert.ok(frozenX > -3 && frozenX < 3, `frozen LOOP should preserve seqGlide=1, got x=${frozenX}`);

  // Slow 0.05x speed scales phase progression 20x slower
  flight.setSeqGlide(1);
  flight.setThrust(0.05);
  assert.equal(flight.thrust, 0.05);
  flight.seqAnchor = { b0: 0, phase0: 0, speed: flight.thrust };
  flight.prevSeqAnchor = null;
  assert.ok(Math.abs(flight.seqPhaseAtBeat(20) - 1) < 1e-9);
});

test('seqSkipFirstGlide stays suppressed across step 0 when stopped/toggling or raising glide, and reanchorSeq ignores horizon jumps', (t) => {
  fixture(t);
  engine.playing = false;
  flight.thrust = 1;
  flight.setSeqTransition('jump');
  flight.setSeqGlide(0.4);
  flight.engageSeq(false);
  flight.seqSteps = [
    { plate: 0, pos: [-3, 0, -0.5], fwd: [1, 0, 0], beats: 4, startBeat: 0 },
    { plate: 6, pos: [3, 0, -0.5], fwd: [1, 0, 0], beats: 4, startBeat: 4 },
  ];
  flight.seqTotalBeats = 8;
  flight.pos = flight.seqSteps[0].pos.slice();

  // Stopped: engageSeq in JUMP -> update -> switch to GLIDE -> update must stay at step 0, not snap to step N-1
  flight.update();
  flight.setSeqTransition('glide');
  flight.update();
  near(flight.pos, [-3, 0, -0.5], 1e-9);
  assert.equal(flight.seqSkipFirstGlide, true);

  // Playing pass 1: raising glide past initial glide window while still in step 0 must stay at step 0
  engine.playing = true;
  engine.clock = [{ t0: 10, b0: 0, bps: 2 }];
  engine.ctx.currentTime = 11.25; // songBeat = 2.5 (< step 0's 4 beats, > 4 * 0.4 = 1.6)
  engine.lastScheduled = 11.25;
  flight.seqAnchor = { b0: 0, phase0: 0, speed: 1 };
  flight.prevSeqAnchor = null;
  flight.update();
  assert.equal(flight.seqSkipFirstGlide, true);
  flight.setSeqGlide(1);
  flight.update();
  near(flight.pos, [-3, 0, -0.5], 1e-9);

  // Cycle 1+ (phase >= seqTotalBeats) clears seqSkipFirstGlide and glides into step 0 normally
  engine.ctx.currentTime = 12.2; // songBeat = 4.4 -> enters step 1 (>= step 0's 4 beats)
  flight.update();
  assert.equal(flight.seqSkipFirstGlide, false);
  const wrapMid = flight.seqEvalAtBeat(8.5);
  assert.equal(wrapMid.stepIndex, 0);
  assert.equal(wrapMid.gliding, true);
  assert.ok(wrapMid.pos[0] > -3 && wrapMid.pos[0] < 3);

  // Rapid setThrust calls while playing (visualBeat < horizonBeat) must not jump visual phase to horizon
  engine.ctx.currentTime = 10.5; // visualBeat = 1.0
  engine.lastScheduled = 10.75; // horizonBeat = 1.5
  flight.seqAnchor = { b0: 0, phase0: 0, speed: 1 };
  flight.prevSeqAnchor = null;
  const beforeVisual = flight.seqPhaseAtBeat(1.0);
  flight.setThrust(0.5);
  flight.setThrust(0.2);
  flight.setThrust(0.05);
  const afterVisual = flight.seqPhaseAtBeat(1.0);
  assert.ok(Math.abs(afterVisual - beforeVisual) < 1e-9, `expected visual phase ${beforeVisual}, got ${afterVisual}`);
});
