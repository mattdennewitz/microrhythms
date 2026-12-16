/* Prototype root UI: TopBar, LayerStrip, HoverPill, Inspector drawer, FlightBar,
 * isolated ProtoOverlays (⌘K / / and ?), capture-phase key arbitration honoring WCAG 2.1.4,
 * and 0-re-render 60 fps onFrame DOM updates. */
import { useCallback, useEffect, useLayoutEffect } from 'react';
import './proto.css';
import { flight } from '../core/flight';
import { app } from '../app/controller';
import { useRevision } from '../app/store';
import { useGlobalKeys } from '../ui/keys';
import { LiveRegion, Toast, useFileDrop } from '../ui/shared';
import { getProtoState, protoActions } from './protoState';
import { ProtoStage } from './ProtoStage';
import { TopBar } from './TopBar';
import { HoverPill } from './HoverPill';
import { LayerStrip } from './LayerStrip';
import { Inspector } from './Inspector';
import { FlightBar } from './FlightBar';
import { ProtoOverlays } from './Overlays';

const TEXT_INPUT_TYPES = ['text', 'search', 'email', 'number', 'password', 'url', 'tel'];
function isTextEntry(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT') return TEXT_INPUT_TYPES.includes((el as HTMLInputElement).type);
  return tag === 'SELECT' || tag === 'TEXTAREA' || el.isContentEditable;
}

export interface ProtoAppProps {
  onSwitchClassic?: () => void;
}

export function ProtoApp({ onSwitchClassic }: ProtoAppProps) {
  if (window.MR_DEBUG) {
    window.MR_DEBUG.protoRenders = ((window.MR_DEBUG.protoRenders as number) || 0) + 1;
  }

  useRevision();
  useGlobalKeys();
  useFileDrop();
  useProtoKeyCapture();

  useLayoutEffect(() => {
    const b = document.body.classList;
    b.toggle('panel-hidden', app.panelHidden);
    b.toggle('flying', flight.on);
    b.toggle('dragover', app.dragover);
  });

  useEffect(() => () => protoActions.closeOverlays(), []);

  const switchClassic = useCallback(() => {
    protoActions.closeOverlays();
    if (onSwitchClassic) {
      onSwitchClassic();
    } else {
      const url = new URL(location.href);
      url.searchParams.delete('ui');
      url.searchParams.delete('proto');
      window.history.replaceState(window.history.state, '', url);
      location.reload();
    }
  }, [onSwitchClassic]);

  return (
    <div id="proto-app" className="proto-root">
      <main>
        <h1 className="sr-only">Orbital Stack — micro-rhythm machine</h1>
        <ProtoStage />
        <TopBar onSwitchClassic={switchClassic} />
        <HoverPill />
        <LayerStrip />
        {flight.on && <FlightBar />}
      </main>
      <Inspector />
      <div id="drop-veil"><div>DROP AUDIO TO SAMPLE</div></div>
      <Toast />
      <LiveRegion />
      <ProtoOverlays onSwitchClassic={switchClassic} />
    </div>
  );
}

export default ProtoApp;

/** Capture-phase window keydown handler sitting above src/ui/keys.ts,
 *  plus document bubble isolation when a modal dialog is open. */
function useProtoKeyCapture() {
  useEffect(() => {
    const ac = new AbortController();
    window.addEventListener('keydown', (e) => {
      const s = getProtoState();
      const kLower = e.key.toLowerCase();

      if (s.paletteOpen || s.helpOpen || s.styleMenuOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          protoActions.closeOverlays();
          return;
        }
      }

      if (e.repeat) return;

      // Chorded shortcut (⌘K / Ctrl+K) is always active per WCAG 2.1.4
      if ((e.metaKey || e.ctrlKey) && kLower === 'k') {
        e.preventDefault();
        e.stopPropagation();
        protoActions.togglePalette();
        return;
      }

      if (s.paletteOpen || s.helpOpen || s.styleMenuOpen) return;

      if (isTextEntry(e.target)) return;

      // Single-character shortcuts (/, ?, I) respect app.shortcuts unless #stage has focus (WCAG 2.1.4)
      const onStage = e.target === document.getElementById('stage');
      const keysLive = app.shortcuts || onStage;
      if (!keysLive) return;

      if (e.key === '/' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        protoActions.setPaletteOpen(true);
        return;
      }

      if ((e.key === '?' || (e.code === 'Slash' && e.shiftKey)) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        protoActions.toggleHelp();
        return;
      }

      if (e.code === 'KeyI' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        app.togglePanel();
      }
    }, { capture: true, signal: ac.signal });

    // Bubble listener on document runs after React #root delegation and before window (keys.ts),
    // keeping modal and menu keystrokes isolated from global shortcuts (Space/F/N/1-7/etc.).
    document.addEventListener('keydown', (e) => {
      const s = getProtoState();
      if (!s.paletteOpen && !s.helpOpen && !s.styleMenuOpen) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') return;
      if (e.key === 'Escape') return;
      if (s.styleMenuOpen && !s.paletteOpen && !s.helpOpen) {
        // Keep Tab/Enter/Space/Arrow/Home/End working natively inside the menu,
        // while preventing single-key shortcuts from leaking to window (keys.ts).
        if (e.key !== 'Tab') e.stopPropagation();
        return;
      }
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      if (
        e.key === ' '
        && target
        && !['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT'].includes(target.tagName)
        && !target.isContentEditable
      ) {
        e.preventDefault();
      }
    }, { signal: ac.signal });

    return () => ac.abort();
  }, []);
}
