import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { setup } from './audio-fixture.mjs';

test('FlightBar and Mix extrusion controls sync, keyboard B/Shift+B/T work, and settings roundtrip in JSON', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.MR));

  // Toggle extrusion on via B shortcut in Orbit view
  await page.keyboard.press('KeyB');
  assert.ok(await page.evaluate(() => window.MR.view.extrudeTarget > 0));
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyB');
  await page.keyboard.up('Shift');
  assert.equal(await page.evaluate(() => window.MR.view.extrudeShape), 'helix');

  // Open Mix tab and verify controls reflect current state
  await page.locator('#panel-toggle').click();
  await page.locator('#proto-tab-mix').click();
  await expect(page.locator('#sl-mix-extrude')).toHaveValue('0.65');
  await expect(page.locator('#extrude-shape-row button.on')).toHaveText('HELIX');

  // Adjust in Mix tab -> enter Flight via F -> verify FlightBar syncs
  await page.locator('#sl-mix-extrude').fill('0.85');
  await page.locator('#extrude-shape-row button', { hasText: 'STRATA' }).click();
  await page.keyboard.press('KeyF');
  await page.locator('#proto-flight').waitFor();
  await expect(page.locator('#sl-extrude')).toHaveValue('0.85');
  await expect(page.locator('#btn-extrude-shape')).toHaveText('SHAPE: STRATA');
  await expect(page.locator('#btn-extrude-shape')).not.toHaveAttribute('aria-pressed');

  // Teleport via button & T shortcut -> lands in manual mode inside a belt
  await page.locator('#btn-flight-teleport').click();
  await page.waitForFunction(() => !window.MR.flight.autopilot && window.MR.view.extrude > 0.5);
  const pos1 = await page.evaluate(() => ({
    on: window.MR.flight.on,
    auto: window.MR.flight.autopilot,
    pos: window.MR.flight.pos.slice(),
    near: window.MR.flight.near ? { inside: window.MR.flight.near.inside, dx: window.MR.flight.near.dx } : null,
  }));
  assert.equal(pos1.on, true);
  assert.equal(pos1.auto, false);
  assert.ok(pos1.near?.inside);

  await page.keyboard.press('KeyT');
  const pos2 = await page.evaluate(() => window.MR.flight.pos.slice());
  assert.notDeepEqual(pos2, pos1.pos);

  // Save .json -> reset extrusion -> reopen .json -> verify extrusion restores
  await page.locator('#proto-tab-output').click();
  const downloading = page.waitForEvent('download');
  await page.locator('#btn-save-project').click();
  const download = await downloading;
  const payload = await readFile(await download.path());
  const parsed = JSON.parse(payload);
  assert.equal(parsed.view.extrudeTarget, 0.85);
  assert.equal(parsed.view.extrudeShape, 'strata');

  await page.locator('#sl-extrude').fill('0');
  await page.locator('#btn-extrude-shape').click();
  assert.equal(await page.evaluate(() => window.MR.view.extrudeTarget), 0);

  await page.locator('#project-input').setInputFiles({ name: 'extrusion.json', mimeType: 'application/json', buffer: payload });
  await expect(page.locator('#sl-extrude')).toHaveValue('0.85');
  await expect(page.locator('#btn-extrude-shape')).toHaveText('SHAPE: STRATA');
});

test('extruded flight sensor slicing changes real-audio hits across belt depth and LOOP freezes extrusion across mid-export edits', async ({ page }) => {
  await setup(page, { mode: 'loop' });
  const result = await page.evaluate(async () => {
    const { engine, flight, stack, view, exporter } = window.MR;
    const p = stack.plates[0];
    stack.plates.forEach((pl, i) => { pl.mute = i !== 0; });
    Object.assign(p, { tracks: 2, steps: 8, dir: 1, chance: 1, fxDensity: 0, drift: 0 });
    const frontChip = { ...p.chips[0], key: 0, track: 0, sector: 0, angle: 0, radius: p.rIn + 0.5 * p.trackW, uDepth: 0.02, fx: null };
    const backChip = { ...p.chips[0], key: 1 * 8 + 4, track: 1, sector: 4, angle: Math.PI, radius: p.rIn + 1.5 * p.trackW, uDepth: 0.98, fx: null };
    p.chips = [frontChip, backChip];

    view.sep = 1; view.sepTarget = 1;
    view.extrude = 1; view.extrudeTarget = 1; view.extrudeShape = 'strata';
    const X = view.plateX(p);
    const bh = view.beltHalf();
    flight.on = true;
    flight.autopilot = false;
    flight.R = 0.22;
    flight.headMix = 0;
    flight.sensorGain = 1;
    flight.vel = [0, 0, 0];

    const renderSlice = async (xPos, rPos) => {
      flight.pos = [xPos, 0, -rPos];
      const plan = exporter.plan();
      const buf = await engine.renderOffline({ ...plan, loop: true, trace: true });
      return {
        keys: [...new Set(buf.trace.map((v) => v.key))],
        xs: [...new Set(buf.trace.map((v) => v.snd))],
        triggers: buf.triggers,
        rms: Math.sqrt(buf.getChannelData(0).reduce((s, v) => s + v * v, 0) / buf.length),
      };
    };

    const front = await renderSlice(X - bh, frontChip.radius);
    const back = await renderSlice(X + bh, backChip.radius);

    // Freeze LOOP plan at front slice, then mutate view extrusion before rendering
    flight.pos = [X - bh, 0, -frontChip.radius];
    const frozenPlan = exporter.plan();
    const frozenFlightOnlyLoop = engine.captureLoop({
      beats: 4, bpm: engine.bpm, seed: engine.rollSeed,
      motions: frozenPlan.motions, flight: frozenPlan.flight,
      panModel: frozenPlan.panModel, fxOn: frozenPlan.fxOn,
    });
    view.extrude = 0; view.extrudeTarget = 0; view.extrudeShape = 'belt'; view.sep = 2.4;
    const frozenBuf = await engine.renderOffline({ ...frozenPlan, loop: true, trace: true });
    const frozenKeys = [...new Set(frozenBuf.trace.map((v) => v.key))];
    const frozenFlightBuf = await engine.renderOffline({
      beats: 4, bpm: engine.bpm, loop: true, loopPlan: frozenFlightOnlyLoop,
      flight: frozenPlan.flight, trace: true,
    });
    const frozenFlightKeys = [...new Set(frozenFlightBuf.trace.map((v) => v.key))];

    return { front, back, frozenKeys, frozenFlightKeys, frontKey: frontChip.key, backKey: backChip.key };
  });

  assert.deepEqual(result.front.keys, [result.frontKey]);
  assert.deepEqual(result.back.keys, [result.backKey]);
  assert.ok(result.front.triggers > 0 && result.front.rms > 1e-4);
  assert.ok(result.back.triggers > 0 && result.back.rms > 1e-4);
  assert.deepEqual(result.frozenKeys, [result.frontKey]);
  assert.deepEqual(result.frozenFlightKeys, [result.frontKey]);
});

test('100% extruded flight frame draw time stays well under 16ms across belt, helix, and strata', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.MR));
  await page.evaluate(() => {
    window.MR.flight.enter(true);
    window.MR.view.extrudeTarget = 1;
    window.MR.view.extrude = 1;
  });
  const timings = {};
  for (const shape of ['belt', 'helix', 'strata']) {
    await page.evaluate((s) => { window.MR.view.extrudeShape = s; }, shape);
    await page.waitForTimeout(250);
    timings[shape] = await page.evaluate(() => window.MR_DEBUG.drawMs);
    assert.ok(Number.isFinite(timings[shape]) && timings[shape] < 16, `${shape} drawMs=${timings[shape]}`);
  }
});
