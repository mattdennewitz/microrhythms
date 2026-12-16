import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

/** Attach pageerror and console.error listeners and fail if any fire during a test. */
function guardErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err?.stack || err}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  return errors;
}

async function openProto(page, url = '/?ui=proto', viewport = { width: 1280, height: 800 }) {
  const errors = guardErrors(page);
  await page.setViewportSize(viewport);
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.MR && window.MR_DEBUG?.uiMode === 'proto'));
  await page.locator('#proto-topbar').waitFor();
  return errors;
}

async function openClassic(page, url = '/', viewport = { width: 1280, height: 800 }) {
  const errors = guardErrors(page);
  await page.setViewportSize(viewport);
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.MR && window.MR_DEBUG?.uiMode === 'classic'));
  await page.locator('#panel').waitFor();
  return errors;
}

/** Build a minimal audible 16-bit mono PCM WAV buffer for file-import parity checks. */
function makeWavBuffer(durationSec = 0.25, sampleRate = 24000) {
  const samples = Math.floor(durationSec * sampleRate);
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples; i++) {
    const val = Math.round(Math.sin(2 * Math.PI * 440 * (i / sampleRate)) * 12000);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

/** Find an exposed cell on a given plate for direct stage pointer tests. */
async function findExposedCell(page, plateIndex, { wantChip = null } = {}) {
  return page.evaluate(({ index, want }) => {
    const { view, stack } = window.MR;
    const p = stack.plates[index];
    const b = view.canvas.getBoundingClientRect();
    for (let track = 0; track < p.tracks; track++) {
      for (let sector = 0; sector < p.steps; sector++) {
        const pt = view.pp(
          view.plateX(p),
          p.rIn + (track + 0.5) * p.trackW,
          p.angleAt(0, false) + (sector * 2 * Math.PI) / p.steps,
        );
        if (!pt) continue;
        const x = b.left + (pt[0] * b.width) / view.w;
        const y = b.top + (pt[1] * b.height) / view.h;
        if (document.elementFromPoint(x, y) !== view.canvas) continue;
        const hit = view.pick(x, y, 0, false);
        if (!hit || hit.plate !== p || !hit.inAnnulus) continue;
        const key = hit.track * p.steps + hit.sector;
        const hasChip = p.chips.some((c) => c.key === key);
        if (want !== null && hasChip !== want) continue;
        return { x, y, track: hit.track, sector: hit.sector, key, on: hasChip };
      }
    }
    return null;
  }, { index: plateIndex, want: wantChip });
}

test('startup via ?ui=proto & ?proto=1 and live switching preserve state, hash, and non-occlusion', async ({ page }) => {
  // 1. Direct ?proto=1 entry
  const errors = await openProto(page, '/?proto=1');
  assert.equal(await page.evaluate(() => window.MR.app.panelHidden), true);
  await expect(page.locator('#proto-topbar')).toBeVisible();
  await expect(page.locator('#proto-layers')).toBeVisible();
  await expect(page.locator('#stage')).toBeVisible();

  // 2. Classic launch -> switch to proto -> switch back to classic
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.MR && window.MR_DEBUG?.uiMode === 'classic'));
  await page.locator('#ui-proto-switch').waitFor();

  // Verify #ui-proto-switch does not occlude the camera center or collide with #panel-toggle
  const classicLayout = await page.evaluate(() => {
    const { view } = window.MR;
    const b = view.canvas.getBoundingClientRect();
    const cx = b.left + (view.cx * b.width) / view.w;
    const cy = b.top + (view.cy * b.height) / view.h;
    const sw = document.getElementById('ui-proto-switch').getBoundingClientRect();
    const pt = document.getElementById('panel-toggle').getBoundingClientRect();
    const overlap = !(sw.right <= pt.left || sw.left >= pt.right || sw.bottom <= pt.top || sw.top >= pt.bottom);
    return { centerUnobscured: document.elementFromPoint(cx, cy) === view.canvas, overlap };
  });
  assert.equal(classicLayout.centerUnobscured, true);
  assert.equal(classicLayout.overlap, false);

  // Mutate state & set a #mr2. share hash before switching
  await page.evaluate(async () => {
    const { engine, app } = window.MR;
    engine.setBpm(136);
    app.select(3);
    app.setPanelHidden(false);
    await app.share();
  });
  await page.waitForFunction(() => location.hash.startsWith('#mr2.'));
  const shareHash = await page.evaluate(() => location.hash);

  // Click live switch to proto
  await page.locator('#ui-proto-switch').click();
  await page.waitForFunction(() => window.MR_DEBUG?.uiMode === 'proto');
  const protoState = await page.evaluate(() => ({
    search: location.search,
    hash: location.hash,
    bpm: window.MR.engine.bpm,
    selected: window.MR.stack.selected,
    panelHidden: window.MR.app.panelHidden,
  }));
  assert.ok(protoState.search.includes('ui=proto'));
  assert.equal(protoState.hash, shareHash);
  assert.equal(protoState.bpm, 136);
  assert.equal(protoState.selected, 3);
  assert.equal(protoState.panelHidden, true, 'Proto starts stage-first with Inspector closed');

  // Switch back to classic and verify Classic's saved panelHidden=false & state are preserved
  await page.locator('#proto-classic-switch').click();
  await page.waitForFunction(() => window.MR_DEBUG?.uiMode === 'classic');
  const backState = await page.evaluate(() => ({
    search: location.search,
    hash: location.hash,
    bpm: window.MR.engine.bpm,
    selected: window.MR.stack.selected,
    panelHidden: window.MR.app.panelHidden,
  }));
  assert.equal(backState.search.includes('ui=proto'), false);
  assert.equal(backState.hash, shareHash);
  assert.equal(backState.bpm, 136);
  assert.equal(backState.selected, 3);
  assert.equal(backState.panelHidden, false);
  assert.deepEqual(errors, []);
});

test('visual clutter and persistent control count drop sharply vs. Classic baseline', async ({ page }) => {
  // Measure Classic baseline
  await openClassic(page, '/', { width: 1280, height: 800 });
  const baseline = await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el || el.closest('[inert], [hidden]')) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const controls = Array.from(document.querySelectorAll('button, input, select')).filter(isVisible).length;
    const panel = document.getElementById('panel');
    const hintBlocks = Array.from(document.querySelectorAll('.hint, .help p, #hud-hint')).filter(isVisible).length;
    return { controls, panelScrollH: panel ? panel.scrollHeight : 0, hintBlocks };
  });
  assert.ok(baseline.controls > 65, `baseline expected > 65 controls, got ${baseline.controls}`);
  assert.ok(baseline.panelScrollH > 2000, `baseline expected > 2000 px panel scroll, got ${baseline.panelScrollH}`);
  assert.ok(baseline.hintBlocks >= 5, `baseline expected inline hint prose, got ${baseline.hintBlocks}`);

  // Measure Prototype on initial launch
  const errors = await openProto(page, '/?ui=proto', { width: 1280, height: 800 });
  const proto = await page.evaluate(() => {
    const isVisible = (el) => {
      if (!el || el.closest('[inert], [hidden]')) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const topbarControls = Array.from(document.querySelectorAll('#proto-topbar button, #proto-topbar input')).filter(isVisible).length;
    const layerControls = Array.from(document.querySelectorAll('#proto-layers button, #proto-layers input')).filter(isVisible).length;
    const allVisibleControls = Array.from(document.querySelectorAll('button, input, select')).filter(isVisible).length;
    const proseHints = Array.from(document.querySelectorAll('p.hint, .hud-hint')).filter(isVisible).length;
    const hoverEl = document.getElementById('proto-hover');
    const hoverVisible = hoverEl ? isVisible(hoverEl) : false;
    const overflowY = document.documentElement.scrollHeight - window.innerHeight;
    return { topbarControls, layerControls, allVisibleControls, proseHints, hoverVisible, overflowY };
  });
  assert.ok(proto.allVisibleControls <= 30, `prototype expected <= 30 persistent controls, got ${proto.allVisibleControls} (topbar=${proto.topbarControls}, layers=${proto.layerControls})`);
  assert.equal(proto.overflowY <= 0, true, `expected 0 px vertical overflow, got ${proto.overflowY}`);
  assert.equal(proto.proseHints, 0, 'expected 0 inline prose hint paragraphs on launch');
  assert.equal(proto.hoverVisible, false, '#proto-hover must be hidden when idle');
  assert.deepEqual(errors, []);
});

test('reduced-step compound workflows: TopBar performance, tight-plate matrix/edit, and 1-click flight', async ({ page }) => {
  const errors = await openProto(page);

  // (1) Performance loop directly from #proto-topbar with 0 scrolling:
  // Play -> Change Tempo -> New Phrase -> Keep Slot 1
  const beforePhrase = await page.evaluate(() => window.MR.stack.plates.map((p) => p.seed));
  await page.locator('#btn-play').click();
  assert.equal(await page.evaluate(() => window.MR.engine.playing), true);

  // Scrub / adjust BPM on #proto-bpm
  const bpmEl = page.locator('#proto-bpm');
  await bpmEl.focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.notEqual(await page.evaluate(() => window.MR.engine.bpm), 112);

  await page.locator('#btn-new-phrase').click();
  const afterPhrase = await page.evaluate(() => window.MR.stack.plates.map((p) => p.seed));
  assert.notDeepEqual(afterPhrase, beforePhrase);

  await page.locator('#proto-keep-row .slot').first().click();
  assert.ok(await page.evaluate(() => window.MR.app.slots[0] !== null));
  await page.locator('#btn-play').click();

  // (2) Edit hidden/tight plate LYR.2 at SPACING = 0.3 via Inspector MATRIX (1 click/cell, no Shift)
  await page.evaluate(() => {
    window.MR.view.sep = window.MR.view.sepTarget = 0.3;
    window.MR.app.select(2);
    const p = window.MR.stack.plates[2];
    p.steps = 8;
    p.tracks = 2;
    p.overrides.clear();
    p.generate();
  });
  // Re-clicking already-selected LYR.2 pill in LayerStrip opens Inspector LAYER tab
  await page.locator('#proto-layers .proto-plate-pill').nth(2).click();
  await expect(page.locator('#panel')).toBeVisible();
  await page.getByRole('button', { name: 'MATRIX', exact: true }).click();
  const matrix = page.locator('#proto-matrix');
  await matrix.waitFor();
  const box = await matrix.boundingBox();
  assert.ok(box && box.width > 40 && box.height > 20);
  const key0Before = await page.evaluate(() => window.MR.stack.plates[2].chips.some((c) => c.key === 0));
  // Track 0 is the bottom row in PlateMatrix (tracks rendered bottom-to-top)
  await page.mouse.click(box.x + box.width / 16, box.y + box.height * 0.75);
  const key0After = await page.evaluate(() => window.MR.stack.plates[2].chips.some((c) => c.key === 0));
  assert.equal(key0After, !key0Before, 'PlateMatrix single click toggles cell without Shift');
  await page.locator('#panel-toggle').click();

  // (3) Stage EDIT tool: 1 click to switch to EDIT, then 1 click per cell (no Shift)
  await page.evaluate(() => {
    window.MR.view.sep = window.MR.view.sepTarget = 1.25;
    window.MR.view.autoOrbit = false;
  });
  await page.locator('#proto-tool-btn').click();
  assert.equal(await page.evaluate(() => document.getElementById('proto-tool-btn')?.textContent?.includes('EDIT')), true);
  const cell = await findExposedCell(page, 6);
  assert.ok(cell, 'expected exposed cell on plate 6');
  await page.mouse.click(cell.x, cell.y);
  assert.equal(
    await page.evaluate((k) => window.MR.stack.plates[6].chips.some((c) => c.key === k), cell.key),
    !cell.on,
    'Stage EDIT tool toggles chip in 1 click without Shift',
  );

  // (4) 1-click Flight reveals #proto-flight with inline sliders (0 sidebar scrolling)
  await page.locator('#dock-fly').click();
  await expect(page.locator('#proto-flight')).toBeVisible();
  await expect(page.locator('#proto-flight #sl-sensorr')).toBeVisible();
  await expect(page.locator('#proto-flight #sl-falloff')).toBeVisible();
  await page.locator('#dock-fly').click();
  assert.deepEqual(errors, []);
});

test('100% capability parity across Transport, Compose, Layer, Stage tools, Flight, Sounds, Output, and Overlays', async ({ page }) => {
  const errors = await openProto(page);

  // ---- Compose: Style popover, Keep slots (bar/phrase/release), Undo/Redo
  await page.locator('#proto-style-btn').click();
  await page.locator('#proto-style-menu').getByRole('menuitemradio', { name: 'glitch', exact: true }).click();
  assert.equal(await page.evaluate(() => window.MR.stack.style), 'glitch');

  // Keep in slot 1, modify, recall at bar & release via ×
  await page.locator('#btn-keep').click();
  await page.locator('#btn-new-phrase').click();
  await page.locator('#proto-keep-row .slot').first().click();
  assert.equal(await page.evaluate(() => window.MR.app.activeSlot), 0);
  await page.locator('#proto-keep-row .x').first().click();
  assert.equal(await page.evaluate(() => window.MR.app.slots[0]), null);

  await page.locator('#btn-undo').click();
  await page.locator('#btn-redo').click();

  // ---- LayerStrip gestures: select, drag level, M mute, Shift+M solo
  const lyr1 = page.locator('#proto-layers button:has-text("LYR.1")').first();
  await lyr1.click();
  assert.equal(await page.evaluate(() => window.MR.stack.selected), 1);

  const lyr1Box = await lyr1.boundingBox();
  const lvlBefore = await page.evaluate(() => window.MR.stack.plates[1].level);
  await page.mouse.move(lyr1Box.x + lyr1Box.width / 2, lyr1Box.y + lyr1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(lyr1Box.x + lyr1Box.width / 2 + 40, lyr1Box.y + lyr1Box.height / 2, { steps: 4 });
  await page.mouse.up();
  const lvlAfter = await page.evaluate(() => window.MR.stack.plates[1].level);
  assert.notEqual(lvlAfter, lvlBefore, 'dragging LayerStrip pill scrubs plate.level');

  await page.locator('#proto-layers .mbtn').nth(1).click();
  assert.equal(await page.evaluate(() => window.MR.stack.plates[1].mute), true);
  await page.locator('#proto-layers .mbtn').nth(1).click({ modifiers: ['Shift'] });
  assert.equal(await page.evaluate(() => window.MR.stack.plates[1].solo), true);
  await page.locator('#proto-layers .mbtn').nth(1).click({ modifiers: ['Shift'] });
  await page.locator('#proto-layers .mbtn').nth(1).click();

  // ---- Inspector LAYER tab: controls, PlateMatrix FX, Map, Pool
  await page.keyboard.press('i');
  await expect(page.locator('#panel')).toBeVisible();
  for (const id of [
    '#sl-steps', '#sl-tracks', '#sl-cycle', '#sl-density', '#sl-scatter', '#sl-onBeat',
    '#sl-chance', '#sl-rest', '#sl-drift', '#sl-micro', '#sl-swing', '#sl-heads', '#sl-fxDensity', '#sl-level',
    '#sl-grainMs', '#sl-slices', '#sl-fadeIn', '#sl-fadeOut', '#sl-spread', '#sl-transpose',
    '#cut-row', '#btn-choke', '#btn-hold', '#btn-mute', '#btn-solo', '#btn-dir', '#btn-regen', '#btn-mutate', '#pool',
  ]) {
    await expect(page.locator(`#panel ${id}`)).toBeAttached();
  }
  await page.getByRole('button', { name: 'MAP', exact: true }).click();
  await expect(page.locator('#panel #map')).toBeVisible();
  await page.getByRole('button', { name: 'CONTROLS', exact: true }).click();

  // ---- Inspector MIX tab: Global, Chip FX, View/Spatial, Shortcuts toggle
  await page.getByRole('tab', { name: 'MIX' }).click();
  for (const id of [
    '#sl-master', '#sl-space', '#sl-sep', '#sl-evolve',
    '#sl-phrase', '#sl-breaks', '#sl-onbeatall', '#sl-fxwet',
    '#btn-mode', '#btn-orbit', '#btn-ear', '#btn-pan',
    '#btn-fx', '#fx-row', '#btn-regen-all', '#btn-mutate-all', '#btn-shortcuts',
  ]) {
    await expect(page.locator(`#panel ${id}`)).toBeVisible();
  }
  await page.locator('#panel #btn-mode').click();
  assert.equal(await page.evaluate(() => window.MR.view.mode), 'SPLIT');
  await page.locator('#panel #btn-mode').click();
  assert.equal(await page.evaluate(() => window.MR.view.mode), 'ORBIT');

  // ---- Inspector SOUNDS tab: upload WAV, toggle builtins, preview, remove, clear
  await page.getByRole('tab', { name: 'SOUNDS' }).click();
  for (const id of ['#dropzone', '#btn-add-sounds', '#btn-mic', '#btn-resample', '#btn-builtins', '#btn-clear-sounds', '#sound-list']) {
    await expect(page.locator(`#panel ${id}`)).toBeVisible();
  }
  await page.locator('#panel #file-input').setInputFiles({
    name: 'proto-tone.wav',
    mimeType: 'audio/wav',
    buffer: makeWavBuffer(),
  });
  await page.waitForFunction(() => window.MR.sounds.list.some((s) => !s.builtin && s.name.includes('PROTO')));
  await page.locator('#sound-list li.user .pv').first().click();
  await page.locator('#sound-list li.user .rm').first().click();
  assert.equal(await page.evaluate(() => window.MR.sounds.list.some((s) => !s.builtin)), false);

  // ---- Inspector OUTPUT tab: phrases, loop/tail, export WAV, save/open JSON, share
  await page.getByRole('tab', { name: 'OUTPUT' }).click();
  for (const id of ['#len-row', '#loop-row', '#btn-export-wav', '#btn-export-stems', '#export-status', '#btn-save-project', '#btn-open-project', '#btn-share']) {
    await expect(page.locator(`#panel ${id}`)).toBeVisible();
  }
  await page.locator('#loop-row button:has-text("LOOP")').click();
  await page.evaluate(() => { window.MR.stack.phraseBars = 1; });
  const wavDownloadPromise = page.waitForEvent('download');
  await page.locator('#btn-export-wav').click();
  const wavDownload = await wavDownloadPromise;
  assert.equal(await wavDownload.failure(), null);
  await page.waitForFunction(() => document.querySelector('#export-status')?.textContent?.startsWith('saved '));
  await page.evaluate(() => { window.MR.stack.phraseBars = 4; });

  const jsonDownloadPromise = page.waitForEvent('download');
  await page.locator('#btn-save-project').click();
  const jsonDownload = await jsonDownloadPromise;
  const savedPayload = await readFile(await jsonDownload.path());
  await page.locator('#project-input').setInputFiles({
    name: 'proto-project.json',
    mimeType: 'application/json',
    buffer: savedPayload,
  });
  await page.locator('#btn-share').click();
  await page.waitForFunction(() => location.hash.startsWith('#mr2.'));
  assert.ok(page.url().includes('ui=proto'));

  // Close inspector before overlay & stage checks
  await page.keyboard.press('p');
  assert.equal(await page.evaluate(() => window.MR.app.panelHidden), true);

  // ---- Stage FX tool + right-click FX + Shift/Alt parity
  await page.locator('#proto-tool-btn').click(); // ORBIT -> EDIT
  await page.locator('#proto-tool-btn').click(); // EDIT -> FX
  const targetCell = await findExposedCell(page, 6, { wantChip: true });
  assert.ok(targetCell, 'need an exposed chip on plate 6');
  const fxBefore = await page.evaluate((k) => window.MR.stack.plates[6].chips.find((c) => c.key === k)?.fx ?? null, targetCell.key);
  await page.mouse.click(targetCell.x, targetCell.y);
  const fxAfter = await page.evaluate((k) => window.MR.stack.plates[6].chips.find((c) => c.key === k)?.fx ?? null, targetCell.key);
  assert.notEqual(fxAfter, fxBefore, 'FX tool click cycles chip FX');
  // Reset tool back to ORBIT
  await page.locator('#proto-tool-btn').click();

  // ---- Command Palette (⌘K / /) & Shortcuts Modal (?) + Escape priority over Flight
  await page.keyboard.press('f');
  assert.equal(await page.evaluate(() => window.MR.flight.on), true);
  await expect(page.locator('#proto-flight')).toBeVisible();
  await page.locator('#proto-flight #dock-auto').click();
  await page.locator('#proto-flight #btn-sensor-chance').click();
  await page.locator('#proto-flight #btn-flight-restart').click();

  // Open Command Palette via '/', type without triggering Space/F/N, close via Escape WITHOUT landing flight
  await page.keyboard.press('/');
  await expect(page.locator('#proto-palette')).toBeVisible();
  await expect(page.locator('#proto-help')).toHaveCount(0);
  await page.keyboard.type('f n ');
  assert.equal(await page.evaluate(() => window.MR.flight.on), true, 'typing in palette must not land flight');
  await page.keyboard.press('Escape');
  await expect(page.locator('#proto-palette')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.MR.flight.on), true, 'Escape closes palette first without landing flight');

  // Open Shortcuts Modal via '?', close via Escape, then Escape lands flight
  await page.keyboard.press('Shift+/');
  await expect(page.locator('#proto-help')).toBeVisible();
  await expect(page.locator('#proto-palette')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#proto-help')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.MR.flight.on), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.MR.flight.on), false);

  assert.deepEqual(errors, []);
});

test('dexterity burst: rapid keyboard sequence and single-polarity drag-paint apply 100% accurately', async ({ page }) => {
  const errors = await openProto(page);

  // 1. Rapid 10+ consecutive keyboard actions without artificial delay
  await page.evaluate(() => {
    const p = window.MR.stack.plates[6];
    p.overrides.set(2, false);
    p.generate();
    window.MR.history.clear();
  });
  await page.locator('#stage').focus();
  const keys = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'ArrowRight', 'ArrowRight', 'Enter', 'Shift+Enter', 'ArrowUp', 'Enter'];
  const t0 = performance.now();
  for (const k of keys) await page.keyboard.press(k);
  const elapsed = performance.now() - t0;
  const burst = await page.evaluate(() => ({
    selected: window.MR.stack.selected,
    cell: { ...window.MR.app.cell },
    past: window.MR.history.past.map((h) => h.label),
  }));
  assert.equal(burst.selected, 6, 'Digit7 left plate 6 selected');
  assert.equal(burst.cell.track, 1, 'ArrowUp moved to track 1');
  assert.equal(burst.cell.sector, 2, '2x ArrowRight moved to sector 2');
  assert.deepEqual(burst.past, ['chip', 'chip fx', 'chip'], `all 3 edits recorded in order (burst took ${elapsed.toFixed(1)}ms)`);

  // Undo burst matches exact count
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await page.evaluate(() => window.MR.history.past.length), 0);

  // 2. Single-polarity drag-paint across PlateMatrix (8 cells -> 1 undo step, deterministic polarity, no flicker)
  await page.evaluate(() => {
    const p = window.MR.stack.plates[0];
    p.steps = 8;
    p.tracks = 2;
    p.overrides.clear();
    for (let k = 0; k < 16; k++) p.overrides.set(k, false);
    p.generate();
    window.MR.app.select(0);
    window.MR.history.clear();
  });
  await page.keyboard.press('i');
  await page.getByRole('button', { name: 'MATRIX', exact: true }).click();
  const matrix = page.locator('#proto-matrix');
  await matrix.waitFor();
  const box = await matrix.boundingBox();
  // Track 0 is the bottom row in PlateMatrix (tracks rendered bottom-to-top)
  const y = box.y + box.height * 0.75;
  await page.mouse.move(box.x + box.width * 0.06, y);
  await page.mouse.down();
  for (let s = 1; s < 8; s++) {
    await page.mouse.move(box.x + box.width * ((s + 0.5) / 8), y);
  }
  await page.mouse.up();

  const painted = await page.evaluate(() => {
    const p = window.MR.stack.plates[0];
    return {
      track0Count: p.chips.filter((c) => c.track === 0).length,
      undoCount: window.MR.history.past.length,
    };
  });
  assert.equal(painted.track0Count, 8, 'drag-paint added all 8 cells on track 0 without flicker');
  assert.equal(painted.undoCount, 1, 'entire drag-paint stroke is 1 undo step');
  assert.deepEqual(errors, []);
});

test('interactive latency bounds (<= 50 ms) and 60 fps zero-React-re-render invariant', async ({ page }) => {
  const errors = await openProto(page);

  // Measure in-browser dispatch-to-DOM/state latency across core interactions
  const latencies = await page.evaluate(() => {
    const measure = (fn) => {
      const t0 = performance.now();
      fn();
      return performance.now() - t0;
    };
    const key = (code, keyVal, opts = {}) => window.dispatchEvent(new KeyboardEvent('keydown', {
      code, key: keyVal, bubbles: true, cancelable: true, ...opts,
    }));
    const results = {};
    results.selectPlate = measure(() => key('Digit4', '4'));
    results.newPhrase = measure(() => key('KeyN', 'n'));
    results.keep = measure(() => key('KeyK', 'k'));
    results.inspector = measure(() => key('KeyI', 'i'));
    results.flight = measure(() => key('KeyF', 'f'));
    results.flightLand = measure(() => key('KeyF', 'f'));
    results.undo = measure(() => key('KeyZ', 'z', { ctrlKey: true }));
    const p = window.MR.stack.plates[0];
    results.toggleCell = measure(() => {
      window.MR.history.push('chip');
      p.toggleCell(0, 0);
      window.MR.app.syncAll();
    });
    return results;
  });
  for (const [name, ms] of Object.entries(latencies)) {
    assert.ok(ms <= 50, `${name} latency ${ms.toFixed(2)} ms exceeded 50 ms bound`);
  }

  // Also check real Playwright end-to-end click latency on #proto-tool-btn & #panel-toggle
  const tClick = performance.now();
  await page.locator('#proto-tool-btn').click();
  const clickMs = performance.now() - tClick;
  assert.ok(clickMs < 250, `Playwright roundtrip click took ${clickMs.toFixed(1)} ms`);

  // Verify 60 fps zero-React-re-render invariant during active idle playback
  await page.locator('#btn-play').click();
  await page.waitForFunction(() => window.MR.engine.playing && window.MR.engine.songBeat(window.MR.engine.visualTime()) > 0.25);
  const rendersBefore = await page.evaluate(() => window.MR_DEBUG.protoRenders);
  await page.waitForTimeout(550);
  const after = await page.evaluate(() => ({
    renders: window.MR_DEBUG.protoRenders,
    drawMs: window.MR_DEBUG.drawMs,
    beat: window.MR.engine.songBeat(window.MR.engine.visualTime()),
  }));
  assert.equal(after.renders, rendersBefore, 'idle 60 fps playback must cause 0 React re-renders');
  assert.ok(after.drawMs < 16, `expected drawMs < 16 ms, got ${after.drawMs}`);
  await page.locator('#btn-play').click();
  assert.deepEqual(errors, []);
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 740, height: 400 },
]) {
  test(`responsive layout & unobscured stage at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    const errors = await openProto(page, '/?ui=proto', viewport);

    // Closed inspector: check no horizontal overflow & unobscured stage center
    const closed = await page.evaluate(() => {
      const { view } = window.MR;
      const b = view.canvas.getBoundingClientRect();
      const cx = b.left + (view.cx * b.width) / view.w;
      const cy = b.top + (view.cy * b.height) / view.h;
      const panel = document.getElementById('panel');
      return {
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        centerUnobscured: document.elementFromPoint(cx, cy) === view.canvas,
        panelInert: panel ? panel.hasAttribute('inert') : false,
      };
    });
    assert.equal(closed.overflowX <= 0, true, `horizontal overflow ${closed.overflowX} at ${viewport.width}x${viewport.height}`);
    assert.equal(closed.centerUnobscured, true, `stage center obscured when closed at ${viewport.width}x${viewport.height}`);
    assert.equal(closed.panelInert, true, 'closed Inspector must have inert attribute');

    // Open inspector: check unobscured camera center adjusts cleanly for drawer/bottom-sheet
    await page.locator('#panel-toggle').click();
    await page.waitForFunction(() => {
      const { view } = window.MR;
      const b = view.canvas.getBoundingClientRect();
      const panel = document.getElementById('panel').getBoundingClientRect();
      const x = b.left + (view.cx * b.width) / view.w;
      const y = b.top + (view.cy * b.height) / view.h;
      const expX = (b.left + (innerWidth <= 760 ? b.right : panel.left)) / 2;
      const expY = (b.top + (innerWidth <= 760 ? panel.top : b.bottom)) / 2;
      return Math.abs(x - expX) < 1 && Math.abs(y - expY) < 1;
    });
    const opened = await page.evaluate(() => {
      const { view } = window.MR;
      const b = view.canvas.getBoundingClientRect();
      const cx = b.left + (view.cx * b.width) / view.w;
      const cy = b.top + (view.cy * b.height) / view.h;
      return { centerUnobscured: document.elementFromPoint(cx, cy) === view.canvas };
    });
    assert.equal(opened.centerUnobscured, true, `stage center obscured when Inspector open at ${viewport.width}x${viewport.height}`);
    await page.locator('#panel-toggle').click();

    // On mobile/narrow (<= 1100px), LayerStrip hides during flight so it never collides with FlightBar
    if (viewport.width <= 1100) {
      await page.locator('#dock-fly').click();
      await expect(page.locator('#proto-flight')).toBeVisible();
      const layersVisible = await page.locator('#proto-layers').isVisible();
      assert.equal(layersVisible, false, `LayerStrip should hide during flight at ${viewport.width}x${viewport.height}`);
      await page.locator('#dock-fly').click();
    }

    assert.deepEqual(errors, []);
  });
}

test('accessibility invariants: landmarks, labels, ARIA states, focus management, and axe-core (if installed)', async ({ page }) => {
  const errors = await openProto(page);

  // Run axe-core automatically if @axe-core/playwright is installed in the workspace
  try {
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    const results = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(results.violations, [], `axe-core violations: ${JSON.stringify(results.violations, null, 2)}`);
  } catch (err) {
    if (!String(err?.code || err).includes('ERR_MODULE_NOT_FOUND') && !String(err).includes('Cannot find package')) throw err;
  }

  // Open Inspector so sliders/tabs are also audited
  await page.locator('#panel-toggle').click();
  const audit = await page.evaluate(() => {
    const h1 = document.querySelector('main h1.sr-only');
    const live = document.getElementById('sr-live');
    const toast = document.getElementById('toast');
    const buttonsWithoutLabel = Array.from(document.querySelectorAll('button'))
      .filter((b) => !b.closest('[inert], [hidden]') && getComputedStyle(b).display !== 'none')
      .filter((b) => !(b.getAttribute('aria-label') || b.textContent?.trim()))
      .map((b) => b.id || b.className);
    const slidersMissingValueText = Array.from(document.querySelectorAll('input[type="range"]'))
      .filter((el) => !el.getAttribute('aria-valuetext'))
      .map((el) => el.id);
    const undersizedControls = Array.from(document.querySelectorAll('#proto-topbar button, #proto-layers button'))
      .filter((b) => getComputedStyle(b).display !== 'none' && !b.hasAttribute('hidden'))
      .filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24) && !b.classList.contains('x');
      })
      .map((b) => ({ id: b.id, text: b.textContent?.trim(), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }));
    return {
      hasH1: Boolean(h1),
      hasLive: Boolean(live),
      hasToast: Boolean(toast),
      buttonsWithoutLabel,
      slidersMissingValueText,
      undersizedControls,
    };
  });
  assert.equal(audit.hasH1, true);
  assert.equal(audit.hasLive, true);
  assert.equal(audit.hasToast, true);
  assert.deepEqual(audit.buttonsWithoutLabel, []);
  assert.deepEqual(audit.slidersMissingValueText, []);
  assert.deepEqual(audit.undersizedControls, []);

  // Verify focus moves into CommandPalette on open and returns to trigger on Escape
  await page.locator('#panel-toggle').click();
  const trigger = page.locator('#proto-palette-btn');
  await trigger.focus();
  await trigger.click();
  const dialog = page.locator('[role="dialog"][aria-modal="true"]');
  await expect(dialog).toBeVisible();
  assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))), true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'proto-palette-btn');

  assert.deepEqual(errors, []);
});

test('regressions: BpmPill double-click reset, Shift+/ opens #proto-help, and modal key isolation off input', async ({ page }) => {
  const errors = await openProto(page);

  // 1. BpmPill click+type to 95, then double-click resets to 112 and exits input mode
  await page.locator('#proto-bpm').click();
  await expect(page.locator('input#proto-bpm')).toBeFocused();
  await page.keyboard.type('95');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.MR.engine.bpm), 95);
  assert.equal(await page.evaluate(() => document.getElementById('proto-bpm')?.tagName), 'BUTTON');

  await page.locator('#proto-bpm').dblclick();
  assert.equal(await page.evaluate(() => window.MR.engine.bpm), 112);
  assert.equal(await page.evaluate(() => document.getElementById('proto-bpm')?.tagName), 'BUTTON');
  await expect(page.locator('#proto-bpm')).toHaveText('112 BPM');

  // Subsequent single-click after double-click must immediately enter edit mode (not swallowed by suppressClick)
  await page.locator('#proto-bpm').click();
  await expect(page.locator('input#proto-bpm')).toBeFocused();
  await page.keyboard.type('128');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => window.MR.engine.bpm), 128);
  await expect(page.locator('#proto-bpm')).toHaveText('128 BPM');

  // 2. Modal keyboard isolation when focus moves off <input> (onto modal title -> body)
  await page.keyboard.press('f');
  assert.equal(await page.evaluate(() => window.MR.flight.on), true);

  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('#proto-palette')).toBeVisible();
  await expect(page.locator('#proto-help')).toHaveCount(0);
  await page.locator('#proto-palette-title').click();
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'BODY');
  await page.keyboard.press('Space');
  await page.keyboard.press('p');
  await page.keyboard.press('f');
  assert.deepEqual(await page.evaluate(() => ({
    playing: window.MR.engine.playing,
    panelHidden: window.MR.app.panelHidden,
    flying: window.MR.flight.on,
  })), { playing: false, panelHidden: true, flying: true });
  await page.keyboard.press('Escape');
  await expect(page.locator('#proto-palette')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.MR.flight.on), true);

  // 3. Shift+/ opens #proto-help (NOT #proto-palette) + key isolation off input
  await page.keyboard.press('Shift+/');
  await expect(page.locator('#proto-help')).toBeVisible();
  await expect(page.locator('#proto-palette')).toHaveCount(0);
  await page.locator('#proto-help-title').click();
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'BODY');
  await page.keyboard.press('Space');
  await page.keyboard.press('p');
  await page.keyboard.press('f');
  assert.deepEqual(await page.evaluate(() => ({
    playing: window.MR.engine.playing,
    panelHidden: window.MR.app.panelHidden,
    flying: window.MR.flight.on,
  })), { playing: false, panelHidden: true, flying: true });
  await page.keyboard.press('Escape');
  await expect(page.locator('#proto-help')).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.MR.flight.on), true);

  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => window.MR.flight.on), false);
  assert.deepEqual(errors, []);
});

test('review fixes: BPM reset preserves redo/activeSlot, EDIT/FX dblclick guard, WCAG shortcuts, and PlateMatrix interpolation & Space', async ({ page }) => {
  const errors = await openProto(page);

  // 1. BPM double-click reset must NOT push a phantom history entry, wipe redo, or clear activeSlot
  await page.evaluate(() => {
    const { app, history, engine } = window.MR;
    history.clear();
    app.keep(0);
    app.newPhrase();
    app.undo(); // creates 1 redo step
    app.keep(1); // sets activeSlot = 1
    engine.setBpm(140);
    app.syncAll();
  });
  const beforeReset = await page.evaluate(() => ({
    past: window.MR.history.past.length,
    future: window.MR.history.future.length,
    activeSlot: window.MR.app.activeSlot,
  }));
  await page.locator('#proto-bpm').dblclick();
  const afterReset = await page.evaluate(() => ({
    bpm: window.MR.engine.bpm,
    past: window.MR.history.past.length,
    future: window.MR.history.future.length,
    activeSlot: window.MR.app.activeSlot,
  }));
  assert.equal(afterReset.bpm, 112);
  assert.equal(afterReset.past, beforeReset.past, 'BPM reset must not push phantom undo step');
  assert.equal(afterReset.future, beforeReset.future, 'BPM reset must not wipe redo stack');
  assert.equal(afterReset.activeSlot, beforeReset.activeSlot, 'BPM reset must not clear activeSlot');

  // 2. dblclick in EDIT and FX modes must NOT reset camera yaw/pitch/zoom
  await page.locator('#proto-tool-btn').click(); // ORBIT -> EDIT
  await page.evaluate(() => {
    window.MR.view.dragYaw = 0.7;
    window.MR.view.dragPitch = 0.3;
    window.MR.view.zoom = 1.5;
  });
  await page.locator('#stage').dblclick({ position: { x: 640, y: 400 } });
  const editCam = await page.evaluate(() => ({ yaw: window.MR.view.dragYaw, pitch: window.MR.view.dragPitch, zoom: window.MR.view.zoom }));
  assert.equal(editCam.yaw, 0.7);
  assert.equal(editCam.pitch, 0.3);
  assert.equal(editCam.zoom, 1.5);
  await page.locator('#proto-tool-btn').click(); // EDIT -> FX
  await page.locator('#stage').dblclick({ position: { x: 640, y: 400 } });
  const fxCam = await page.evaluate(() => ({ yaw: window.MR.view.dragYaw, zoom: window.MR.view.zoom }));
  assert.equal(fxCam.yaw, 0.7);
  assert.equal(fxCam.zoom, 1.5);
  await page.locator('#proto-tool-btn').click(); // FX -> ORBIT
  await page.locator('#stage').dblclick({ position: { x: 640, y: 400 } });
  const orbitCam = await page.evaluate(() => ({ yaw: window.MR.view.dragYaw, pitch: window.MR.view.dragPitch, zoom: window.MR.view.zoom }));
  assert.deepEqual(orbitCam, { yaw: 0, pitch: 0, zoom: 1 });

  // 3. WCAG 2.1.4: app.shortcuts === false suppresses single-key '/' and '?' off #stage, while Ctrl/Meta+K still opens palette
  await page.evaluate(() => { window.MR.app.shortcuts = false; window.MR.app.syncAll(); });
  await page.locator('#btn-keep').focus();
  await page.keyboard.press('/');
  await expect(page.locator('#proto-palette')).toHaveCount(0);
  await page.keyboard.press('Shift+/');
  await expect(page.locator('#proto-help')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('#proto-palette')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#proto-palette')).toHaveCount(0);
  // Restore shortcuts
  await page.evaluate(() => { window.MR.app.shortcuts = true; window.MR.app.syncAll(); });

  // 4. PlateMatrix fast drag interpolation (single jump across 8 cells paints all 8) + Space toggles Play/Stop (not cell)
  await page.evaluate(() => {
    const p = window.MR.stack.plates[0];
    p.steps = 8;
    p.tracks = 2;
    p.overrides.clear();
    for (let k = 0; k < 16; k++) p.overrides.set(k, false);
    p.generate();
    window.MR.app.select(0);
    window.MR.history.clear();
  });
  await page.keyboard.press('i');
  await page.getByRole('button', { name: 'MATRIX', exact: true }).click();
  const matrix = page.locator('#proto-matrix');
  await matrix.waitFor();
  const box = await matrix.boundingBox();
  const y = box.y + box.height * 0.75;
  await page.mouse.move(box.x + box.width * (0.5 / 8), y);
  await page.mouse.down();
  // Single fast jump from cell 0 directly to cell 7 (1 pointermove step)
  await page.mouse.move(box.x + box.width * (7.5 / 8), y, { steps: 1 });
  await page.mouse.up();
  const interpCount = await page.evaluate(() => window.MR.stack.plates[0].chips.filter((c) => c.track === 0).length);
  assert.equal(interpCount, 8, 'fast single-jump drag must interpolate all intermediate cells');

  // Space on focused PlateMatrix toggles Play/Stop without toggling a cell
  await matrix.focus();
  const chipsBeforeSpace = await page.evaluate(() => window.MR.stack.plates[0].chips.length);
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => window.MR.engine.playing), true, 'Space on PlateMatrix starts playback');
  assert.equal(await page.evaluate(() => window.MR.stack.plates[0].chips.length), chipsBeforeSpace, 'Space must not toggle a matrix cell');
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => window.MR.engine.playing), false, 'Space on PlateMatrix stops playback');

  // Mid-drag plate switch (Digit2) must cancel PlateMatrix drag cleanly without editing plate 1
  const plate1Before = await page.evaluate(() => window.MR.stack.plates[1].chips.map((c) => c.key));
  await page.mouse.move(box.x + box.width * (0.5 / 8), y);
  await page.mouse.down();
  await page.keyboard.press('Digit2');
  await page.mouse.move(box.x + box.width * (6.5 / 8), y, { steps: 3 });
  await page.mouse.up();
  const plate1After = await page.evaluate(() => window.MR.stack.plates[1].chips.map((c) => c.key));
  assert.deepEqual(plate1After, plate1Before, 'mid-drag plate switch must not paint onto newly selected plate');

  // LayerStrip peak indicator stays 1px wide inside .bar bounds (no overflowing 100% layer)
  const peakGeom = await page.evaluate(() => {
    window.MR.stack.plates[0].meter = 1.0;
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const bar = document.querySelector('#proto-layers .proto-plate-pill .bar');
      const peak = bar?.querySelector('s');
      const br = bar.getBoundingClientRect();
      const pr = peak.getBoundingClientRect();
      window.MR.stack.plates[0].meter = 0;
      resolve({ barRight: br.right, peakRight: pr.right, peakWidth: pr.width });
    })));
  });
  assert.ok(peakGeom.peakWidth <= 2, `peak indicator width should be ~1px, got ${peakGeom.peakWidth}`);
  assert.ok(peakGeom.peakRight <= peakGeom.barRight + 0.5, `peak (${peakGeom.peakRight}) overflowed bar (${peakGeom.barRight})`);

  assert.deepEqual(errors, []);
});

test('review fixes: modal Tab trap, valid combobox/listbox ARIA, style menu nav, tablist arrows, TopBar clearance, HoverPill priority, and overlay render isolation', async ({ page }) => {
  const errors = await openProto(page);

  // 1. Overlay toggle must NOT re-render ProtoApp root
  const rendersBeforePalette = await page.evaluate(() => window.MR_DEBUG.protoRenders);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.locator('#proto-palette')).toBeVisible();
  const rendersWithPalette = await page.evaluate(() => window.MR_DEBUG.protoRenders);
  assert.equal(rendersWithPalette, rendersBeforePalette, 'opening CommandPalette must not re-render ProtoApp root');

  // 2. CommandPalette valid combobox/listbox ARIA (no <button> nested inside role="option") + Tab trap
  const paletteAudit = await page.evaluate(() => {
    const input = document.getElementById('proto-palette-input');
    const nestedButtons = document.querySelectorAll('#proto-palette [role="option"] button').length;
    const optionsCount = document.querySelectorAll('#proto-palette [role="option"]').length;
    return {
      role: input?.getAttribute('role'),
      activeDesc: input?.getAttribute('aria-activedescendant'),
      nestedButtons,
      optionsCount,
    };
  });
  assert.equal(paletteAudit.role, 'combobox');
  assert.ok(paletteAudit.activeDesc?.startsWith('proto-pal-opt-'));
  assert.equal(paletteAudit.nestedButtons, 0, 'must not nest <button> inside role="option"');
  assert.ok(paletteAudit.optionsCount > 10);

  // Tab repeatedly inside CommandPalette must stay trapped inside #proto-palette
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('#proto-palette')));
    assert.equal(inside, true, `Tab step ${i + 1} escaped CommandPalette focus trap`);
  }
  await page.keyboard.press('Escape');

  // 3. ShortcutsModal Tab focus trap
  await page.keyboard.press('Shift+/');
  await expect(page.locator('#proto-help')).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('#proto-help')));
    assert.equal(inside, true, `Tab step ${i + 1} escaped ShortcutsModal focus trap`);
  }
  await page.keyboard.press('Escape');

  // 4. Style menu keyboard arrows, shortcut isolation, ArrowUp -> last item, Escape restore, and Tab advance
  await page.locator('#proto-style-btn').focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#proto-style-menu')).toBeVisible();
  const lastStyleFocused = await page.evaluate(() => ({
    role: document.activeElement?.getAttribute('role'),
    text: document.activeElement?.textContent?.trim(),
    last: window.MR.stack.STYLE_NAMES[window.MR.stack.STYLE_NAMES.length - 1],
  }));
  assert.equal(lastStyleFocused.role, 'menuitemradio');
  assert.equal(lastStyleFocused.text, lastStyleFocused.last, 'ArrowUp on style button focuses last style');

  // Single-key shortcuts (f, /) must NOT leak while style menu is open
  await page.keyboard.press('f');
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => window.MR.flight.on), false, 'f must not enter flight while style menu is open');
  await expect(page.locator('#proto-palette')).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(page.locator('#proto-style-menu')).toHaveCount(0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'proto-style-btn');

  // Tab out of style menu closes it and advances focus to #btn-keep (must not trap back on trigger)
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#proto-style-menu')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.locator('#proto-style-menu')).toHaveCount(0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'btn-keep', 'Tab from style menu must advance to #btn-keep');

  // 5. Inspector tablist roving focus (ArrowRight/Left/Home/End) & aria-controls
  await page.keyboard.press('i');
  await page.locator('#proto-tab-layer').focus();
  assert.equal(await page.locator('#proto-tab-layer').getAttribute('aria-controls'), 'proto-inspector-panel');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'proto-tab-mix');
  await page.keyboard.press('End');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'proto-tab-output');
  // Verify restored button tooltips in OutputTab
  assert.ok((await page.locator('#btn-export-wav').getAttribute('title'))?.length > 10);
  assert.ok((await page.locator('#btn-export-stems').getAttribute('title'))?.length > 10);
  await page.keyboard.press('Home');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'proto-tab-layer');

  // 6. TopBar wrapping with Inspector open + 4 populated keep slots must NOT overlap #proto-hover or #toast
  await page.evaluate(() => {
    const { app, view, stack } = window.MR;
    for (let i = 0; i < 4; i++) app.keep(i);
    view.cursorCell = { plate: stack.plates[0], track: 0, sector: 0 };
    app.toast('Topbar clearance check');
  });
  await page.waitForTimeout(100);
  const clearance = await page.evaluate(() => {
    const bar = document.getElementById('proto-topbar').getBoundingClientRect();
    const hover = document.getElementById('proto-hover').getBoundingClientRect();
    const toast = document.getElementById('toast').getBoundingClientRect();
    return { barBottom: bar.bottom, hoverTop: hover.top, toastTop: toast.top };
  });
  assert.ok(clearance.hoverTop >= clearance.barBottom - 0.5, `HoverPill (${clearance.hoverTop}) overlapped TopBar (${clearance.barBottom})`);
  assert.ok(clearance.toastTop >= clearance.barBottom - 0.5, `Toast (${clearance.toastTop}) overlapped TopBar (${clearance.barBottom})`);

  // 7. HoverPill priority: queued switch beats cursorCell, chip hover includes RATE/P%, and idle flight stays hidden
  await page.evaluate(async () => {
    const { engine, app, view, stack } = window.MR;
    await engine.start();
    view.cursorCell = { plate: stack.plates[0], track: 0, sector: 0 };
    app.queuePhrase();
  });
  await page.waitForFunction(() => document.getElementById('proto-hover')?.textContent?.includes('QUEUED'));
  const hoverQueued = await page.locator('#proto-hover').textContent();
  assert.ok(hoverQueued?.includes('QUEUED'), `expected QUEUED in HoverPill, got "${hoverQueued}"`);

  // Chip hover includes RATE and P%
  await page.evaluate(() => {
    const { view, stack, engine } = window.MR;
    engine.stop();
    const p = stack.plates[0];
    view.hover = { plate: p, chip: p.chips[0] };
  });
  await page.waitForFunction(() => document.getElementById('proto-hover')?.textContent?.includes('RATE '));
  const hoverChip = await page.locator('#proto-hover').textContent();
  assert.ok(hoverChip?.includes('RATE ') && hoverChip?.includes('P '), `expected RATE and P% in chip hover, got "${hoverChip}"`);

  // Idle flight must keep HoverPill hidden (no duplication with FlightBar)
  await page.evaluate(() => {
    const { view, flight } = window.MR;
    view.hover = null;
    view.cursorCell = null;
    if (!flight.on) flight.enter(true);
  });
  await page.waitForFunction(() => document.getElementById('proto-hover')?.hidden === true);
  await page.evaluate(() => { if (window.MR.flight.on) window.MR.flight.exit(); });

  assert.deepEqual(errors, []);
});
