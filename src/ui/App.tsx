/* The whole page: stage + HUD, panel, flight dock, drop veil, toast, live region. */
import { useLayoutEffect } from 'react';
import { flight } from '../core/flight';
import { app } from '../app/controller';
import { useRevision } from '../app/store';
import { Stage } from './Stage';
import { Hud } from './Hud';
import { Panel } from './Panel';
import { Toggle } from './controls';
import { useGlobalKeys } from './keys';
import { autopilotLabel, HoldButton, LiveRegion, Toast, useFileDrop } from './shared';

export function App({ onSwitchProto }: { onSwitchProto?: () => void } = {}) {
  useRevision();
  useGlobalKeys();
  useFileDrop();

  // body classes drive the layout CSS (panel slide, flight dock, drop veil)
  useLayoutEffect(() => {
    const b = document.body.classList;
    b.toggle('panel-hidden', app.panelHidden);
    b.toggle('flying', flight.on);
    b.toggle('dragover', app.dragover);
  });

  return (
    <>
      <main>
        <h1 className="sr-only">Orbital Stack — micro-rhythm machine</h1>
        <Stage />
        <Hud />
        <div className="classic-corner-actions">
          <button id="ui-proto-switch" type="button" className="ghost" title="Open Orbital Stack Prototype UI"
            onClick={() => {
              if (onSwitchProto) onSwitchProto();
              else {
                const u = new URL(location.href);
                u.searchParams.set('ui', 'proto');
                window.history.replaceState(window.history.state, '', u);
                location.reload();
              }
            }}>NEW UI ↗</button>
          <button id="panel-toggle" type="button" className="ghost" title="Toggle panel (P)" aria-controls="panel"
            aria-expanded={app.panelHidden ? 'false' : 'true'} onClick={() => app.togglePanel()}>≡ PANEL</button>
        </div>
        <FlyDock />
      </main>
      <Panel />
      <div id="drop-veil"><div>DROP AUDIO TO SAMPLE</div></div>
      <Toast />
      <LiveRegion />
    </>
  );
}

/** On-canvas dock: FLY/LAND always reachable (mobile panel is hidden), plus
 *  hold-to-thrust buttons so flight works with touch or mouse alone. */
function FlyDock() {
  return (
    <div id="fly-dock" role="toolbar" aria-label="Flight controls" className={flight.on ? 'flying' : undefined}>
      <button id="dock-fly" type="button" className="ghost" title="Fly / land (F)" onClick={() => app.toggleFlight()}>{flight.on ? '✈ LAND' : '✈ FLY'}</button>
      <span className="dock-flight">
        <Toggle id="dock-auto" className="ghost" on={flight.autopilot} title="Autopilot / manual (C)" onClick={() => app.toggleAutopilot()}>{autopilotLabel()}</Toggle>
        <HoldButton id="dock-fwd" k="w" title="Hold: thrust forward (W)">▲ THRUST</HoldButton>
        <HoldButton id="dock-back" k="s" title="Hold: reverse (S)">▼</HoldButton>
        <HoldButton id="dock-brake" k="x" title="Hold: brake (X)">■ BRAKE</HoldButton>
      </span>
    </div>
  );
}
