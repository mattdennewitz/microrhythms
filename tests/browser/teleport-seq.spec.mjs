import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { setup } from './audio-fixture.mjs';

test('teleport sequencer UI & shortcuts (J, G, Shift+J, W), JSON roundtrip, and <16ms drawMs', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.MR));

  // Press J from Orbit view -> takes off into Flight in SEQ mode
  await page.keyboard.press('KeyJ');
  await page.locator('#proto-flight').waitFor();
  await expect(page.locator('#btn-flight-seq')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#btn-seq-transition')).toHaveText('WARP: JUMP');
  await page.locator('#btn-seq-reroll').waitFor();
  await page.locator('.proto-seq-strip').waitFor();

  const seq1 = await page.evaluate(() => ({
    on: window.MR.flight.on,
    seqOn: window.MR.flight.seqOn,
    seed: window.MR.flight.seqSeed,
    steps: window.MR.flight.seqSteps.length,
    ribbonSteps: document.querySelectorAll('.proto-seq-step').length,
  }));
  assert.equal(seq1.on, true);
  assert.equal(seq1.seqOn, true);
  assert.ok(seq1.steps >= 6 && seq1.steps <= 10);
  assert.equal(seq1.ribbonSteps, seq1.steps);

  // Press G -> switches WARP: JUMP -> WARP: GLIDE
  await page.keyboard.press('KeyG');
  await expect(page.locator('#btn-seq-transition')).toHaveText('WARP: GLIDE');
  assert.equal(await page.evaluate(() => window.MR.flight.seqTransition), 'glide');

  // Press Shift+J -> re-rolls a fresh sequence
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyJ');
  await page.keyboard.up('Shift');
  const seq2 = await page.evaluate(() => ({
    seed: window.MR.flight.seqSeed,
    steps: window.MR.flight.seqSteps.length,
  }));
  assert.notEqual(seq2.seed, seq1.seed);
  assert.ok(seq2.steps >= 6 && seq2.steps <= 10);

  // Frame drawMs stays well under 16 ms with SEQ minimap overlay
  await page.waitForTimeout(250);
  const drawMs = await page.evaluate(() => window.MR_DEBUG.drawMs);
  assert.ok(Number.isFinite(drawMs) && drawMs < 16, `SEQ drawMs=${drawMs}`);

  // Save & reopen JSON roundtrips sequencer state
  await page.locator('#panel-toggle').click();
  await page.locator('#proto-tab-output').click();
  const downloading = page.waitForEvent('download');
  await page.locator('#btn-save-project').click();
  const download = await downloading;
  const payload = await readFile(await download.path());
  const parsed = JSON.parse(payload);
  assert.equal(parsed.flight.seq.on, true);
  assert.equal(parsed.flight.seq.transition, 'glide');
  assert.equal(parsed.flight.seq.seed, seq2.seed);

  // Manual takeover with W disengages sequencer cleanly
  await page.keyboard.down('KeyW');
  await page.waitForFunction(() => !window.MR.flight.seqOn && !window.MR.flight.autopilot);
  await page.keyboard.up('KeyW');
  await expect(page.locator('#btn-flight-seq')).toHaveAttribute('aria-pressed', 'false');

  // Reopen saved JSON -> restores SEQ GLIDE and exact seed
  await page.locator('#project-input').setInputFiles({ name: 'seq.json', mimeType: 'application/json', buffer: payload });
  await expect(page.locator('#btn-flight-seq')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#btn-seq-transition')).toHaveText('WARP: GLIDE');
  assert.equal(await page.evaluate(() => window.MR.flight.seqSeed), seq2.seed);
});

test('real-audio JUMP skips middle plate completely while GLIDE sweeps and fires middle plate in LOOP and AS PLAYED', async ({ page }) => {
  await setup(page, { bpm: 120, phraseBars: 1, phrases: 1, mode: 'loop', audible: 7 });

  const res = await page.evaluate(async () => {
    const { engine, stack, sounds, flight, view, exporter } = window.MR;
    const freqs = [400, 900, 1600];
    const plateIndices = [0, 3, 6];
    const xs = [-3, 0, 3];

    stack.plates.forEach((p) => { p.mute = true; p.chips = []; });

    for (let k = 0; k < 3; k++) {
      const hz = freqs[k];
      const buffer = new AudioBuffer({ length: 48000, sampleRate: 48000, numberOfChannels: 1 });
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = 0.25 * Math.sin(2 * Math.PI * hz * i / 48000);
      const src = sounds.add(`SeqTest ${hz} Hz`, buffer);
      const p = stack.plates[plateIndices[k]];
      Object.assign(p, {
        mute: false, x: xs[k], rIn: 0.45, rOut: 0.75, tracks: 1, steps: 8,
        cycle: 1, dir: 1, chance: 1, fxDensity: 0, drift: 0, micro: 0, swing: 0,
        grainMs: 90, cut: 'overlap', level: 0.6,
      });
      p.sourceIds = new Set([src.id]);
      p.overrides.clear();
      for (let s = 0; s < 8; s++) p.overrides.set(s, true);
      p.generate();
      p.phiFrozen = p.phase0;
      p.startMotion();
    }

    view.sep = 1; view.sepTarget = 1; view.extrude = 0; view.extrudeTarget = 0;
    Object.assign(flight, {
      on: true, autopilot: false, seqOn: true, savedSeqOn: true,
      R: 0.28, headMix: 0, sensorGain: 1, falloff: 0.25, thrust: 1, useChance: false,
      seqSteps: [
        { plate: 0, pos: [-3, 0, -0.6], fwd: [1, 0, 0], beats: 1, startBeat: 0 },
        { plate: 6, pos: [3, 0, -0.6], fwd: [1, 0, 0], beats: 2, startBeat: 1 },
      ],
      seqTotalBeats: 3,
      seqSeed: 99,
      seqAnchor: { b0: 0, phase0: 0, speed: 1 },
      prevSeqAnchor: null,
      seqSkipFirstGlide: false,
    });

    function bandEnergy(buf, targetHz) {
      const ch0 = buf.getChannelData(0), ch1 = buf.getChannelData(1);
      const sr = buf.sampleRate;
      let total = 0;
      for (let base = 0; base < buf.length; base += 480) {
        let re = 0, im = 0;
        const n = Math.min(480, buf.length - base);
        for (let i = 0; i < n; i++) {
          const mono = ch0[base + i] + ch1[base + i];
          const ang = 2 * Math.PI * targetHz * i / sr;
          re += mono * Math.cos(ang);
          im += mono * Math.sin(ang);
        }
        total += re * re + im * im;
      }
      return total;
    }

    function measureBuf(buf) {
      return {
        plateIndices: [...new Set(buf.trace.map((v) => v.plate))],
        triggers: buf.triggers,
        e400: bandEnergy(buf, 400),
        e900: bandEnergy(buf, 900),
        e1600: bandEnergy(buf, 1600),
      };
    }

    // 1. JUMP mode LOOP
    flight.setSeqTransition('jump');
    exporter.mode = 'loop';
    const jumpPlan = exporter.plan();
    const jumpBuf = await engine.renderOffline({ ...jumpPlan, loop: true, trace: true });

    // 2. GLIDE mode LOOP + snapshot isolation check
    flight.setSeqTransition('glide');
    const glidePlan = exporter.plan();
    // Mutate live sequencer after plan capture — frozen LOOP plan must be immune
    flight.rerollSeq();
    flight.disengageSeq();
    const glideBuf = await engine.renderOffline({ ...glidePlan, loop: true, trace: true });

    // 3. Stopped AS PLAYED in GLIDE mode
    flight.engageSeq(false);
    flight.setSeqTransition('glide');
    flight.seqSteps = [
      { plate: 0, pos: [-3, 0, -0.6], fwd: [1, 0, 0], beats: 1, startBeat: 0 },
      { plate: 6, pos: [3, 0, -0.6], fwd: [1, 0, 0], beats: 2, startBeat: 1 },
    ];
    flight.seqTotalBeats = 3;
    flight.seqAnchor = { b0: 0, phase0: 0, speed: 1 };
    exporter.mode = 'tail';
    const tailPlan = exporter.plan();
    const tailBuf = await engine.renderOffline({ ...tailPlan, loop: false, tail: 0.5, trace: true });

    return {
      jump: measureBuf(jumpBuf),
      glide: measureBuf(glideBuf),
      tail: measureBuf(tailBuf),
    };
  });

  // JUMP: hits 0 (400 Hz) and 6 (1600 Hz), NEVER middle plate 3 (900 Hz)
  assert.ok(res.jump.plateIndices.includes(0));
  assert.ok(res.jump.plateIndices.includes(6));
  assert.equal(res.jump.plateIndices.includes(3), false, `JUMP unexpectedly hit middle plate: ${res.jump.plateIndices}`);
  assert.ok(res.jump.e400 > 1 && res.jump.e1600 > 1);
  assert.ok(res.jump.e900 < 0.01 * Math.min(res.jump.e400, res.jump.e1600), `JUMP leaked 900 Hz energy: ${res.jump.e900}`);

  // GLIDE: sweeps middle plate 3 (900 Hz) in both LOOP and AS PLAYED
  assert.ok(res.glide.plateIndices.includes(3), `GLIDE LOOP missed middle plate: ${res.glide.plateIndices}`);
  assert.ok(res.glide.e900 > 10 * res.jump.e900, `GLIDE LOOP 900 Hz energy ${res.glide.e900} vs JUMP ${res.jump.e900}`);
  assert.ok(res.tail.plateIndices.includes(3), `GLIDE AS PLAYED missed middle plate: ${res.tail.plateIndices}`);
  assert.ok(res.tail.e900 > 10 * res.jump.e900, `GLIDE AS PLAYED 900 Hz energy ${res.tail.e900} vs JUMP ${res.jump.e900}`);
});
