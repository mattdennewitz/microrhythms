/* Prototype UI state store: keeps prototype-only view/tool/overlay state
 * outside core singletons. Inspector open/close is unified with `app.panelHidden`.
 * All overlay mutations enforce mutual exclusion so only one overlay can be open. */
import { useSyncExternalStore } from 'react';

export type ProtoTab = 'layer' | 'mix' | 'sounds' | 'output';
export type StageTool = 'orbit' | 'edit' | 'fx';
export type LayerSubView = 'controls' | 'matrix' | 'map';

export interface ProtoUiState {
  tab: ProtoTab;
  stageTool: StageTool;
  layerView: LayerSubView;
  paletteOpen: boolean;
  helpOpen: boolean;
  styleMenuOpen: boolean;
}

const TOOL_ORDER: StageTool[] = ['orbit', 'edit', 'fx'];

let state: ProtoUiState = {
  tab: 'layer',
  stageTool: 'orbit',
  layerView: 'controls',
  paletteOpen: false,
  helpOpen: false,
  styleMenuOpen: false,
};

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function getProtoState(): ProtoUiState {
  return state;
}

export function subscribeProtoState(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useProtoState(): ProtoUiState {
  return useSyncExternalStore(subscribeProtoState, getProtoState);
}

export function useProtoSelector<T>(selector: (s: ProtoUiState) => T): T {
  return useSyncExternalStore(subscribeProtoState, () => selector(getProtoState()));
}

function update(patch: Partial<ProtoUiState>) {
  for (const key of Object.keys(patch) as Array<keyof ProtoUiState>) {
    if (state[key] !== patch[key]) {
      state = { ...state, ...patch };
      emit();
      return;
    }
  }
}

export function resetProtoState() {
  update({
    tab: 'layer',
    stageTool: 'orbit',
    layerView: 'controls',
    paletteOpen: false,
    helpOpen: false,
    styleMenuOpen: false,
  });
}

export const protoActions = {
  setTab(tab: ProtoTab) { update({ tab }); },
  setStageTool(stageTool: StageTool) { update({ stageTool }); },
  cycleStageTool() {
    const i = TOOL_ORDER.indexOf(state.stageTool);
    update({ stageTool: TOOL_ORDER[(i + 1) % TOOL_ORDER.length] });
  },
  setLayerView(layerView: LayerSubView) { update({ layerView }); },
  setPaletteOpen(paletteOpen: boolean) {
    update({ paletteOpen, ...(paletteOpen ? { helpOpen: false, styleMenuOpen: false } : {}) });
  },
  togglePalette() { this.setPaletteOpen(!state.paletteOpen); },
  setHelpOpen(helpOpen: boolean) {
    update({ helpOpen, ...(helpOpen ? { paletteOpen: false, styleMenuOpen: false } : {}) });
  },
  toggleHelp() { this.setHelpOpen(!state.helpOpen); },
  setStyleMenuOpen(styleMenuOpen: boolean) {
    update({ styleMenuOpen, ...(styleMenuOpen ? { paletteOpen: false, helpOpen: false } : {}) });
  },
  toggleStyleMenu() { this.setStyleMenuOpen(!state.styleMenuOpen); },
  closeOverlays() {
    update({ paletteOpen: false, helpOpen: false, styleMenuOpen: false });
  },
  reset: resetProtoState,
};
