import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  getProtoState,
  protoActions,
  resetProtoState,
  subscribeProtoState,
} from '../src/proto/protoState.ts';

beforeEach(() => {
  resetProtoState();
});

test('protoState initializes with stage-first defaults and no duplicate inspector flag', () => {
  const s = getProtoState();
  assert.equal(s.tab, 'layer');
  assert.equal(s.stageTool, 'orbit');
  assert.equal(s.layerView, 'controls');
  assert.equal(s.paletteOpen, false);
  assert.equal(s.helpOpen, false);
  assert.equal(s.styleMenuOpen, false);
  assert.equal('inspectorOpen' in s, false, 'inspector open/close lives in app.panelHidden');
});

test('tab transitions update state, skip no-op updates, and unsubscribe cleanly', () => {
  const seen = [];
  const off = subscribeProtoState(() => seen.push(getProtoState().tab));
  for (const tab of ['mix', 'sounds', 'output', 'layer']) {
    protoActions.setTab(tab);
    assert.equal(getProtoState().tab, tab);
  }
  // Setting identical value must not re-emit
  protoActions.setTab('layer');
  assert.deepEqual(seen, ['mix', 'sounds', 'output', 'layer']);
  off();
  protoActions.setTab('mix');
  assert.equal(seen.length, 4);
});

test('stageTool transitions and cycling cover orbit -> edit -> fx -> orbit', () => {
  assert.equal(getProtoState().stageTool, 'orbit');
  protoActions.cycleStageTool();
  assert.equal(getProtoState().stageTool, 'edit');
  protoActions.cycleStageTool();
  assert.equal(getProtoState().stageTool, 'fx');
  protoActions.cycleStageTool();
  assert.equal(getProtoState().stageTool, 'orbit');

  protoActions.setStageTool('fx');
  assert.equal(getProtoState().stageTool, 'fx');
});

test('layerView transitions cover controls, matrix, and map', () => {
  for (const view of ['matrix', 'map', 'controls']) {
    protoActions.setLayerView(view);
    assert.equal(getProtoState().layerView, view);
  }
});

test('protoActions overlays are strictly mutually exclusive and closeOverlays clears all', () => {
  protoActions.setPaletteOpen(true);
  assert.deepEqual(
    { p: getProtoState().paletteOpen, h: getProtoState().helpOpen, m: getProtoState().styleMenuOpen },
    { p: true, h: false, m: false },
  );

  protoActions.setHelpOpen(true);
  assert.deepEqual(
    { p: getProtoState().paletteOpen, h: getProtoState().helpOpen, m: getProtoState().styleMenuOpen },
    { p: false, h: true, m: false },
  );

  protoActions.setStyleMenuOpen(true);
  assert.deepEqual(
    { p: getProtoState().paletteOpen, h: getProtoState().helpOpen, m: getProtoState().styleMenuOpen },
    { p: false, h: false, m: true },
  );

  protoActions.togglePalette();
  assert.deepEqual(
    { p: getProtoState().paletteOpen, h: getProtoState().helpOpen, m: getProtoState().styleMenuOpen },
    { p: true, h: false, m: false },
  );

  protoActions.closeOverlays();
  assert.deepEqual(
    { p: getProtoState().paletteOpen, h: getProtoState().helpOpen, m: getProtoState().styleMenuOpen },
    { p: false, h: false, m: false },
  );
});
