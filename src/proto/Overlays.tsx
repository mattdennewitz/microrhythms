/* Prototype modal overlays: CommandPalette (⌘K / /) and ShortcutsModal (?).
 * Both implement accessible modal focus capture/restoration, Tab focus trapping,
 * and valid ARIA combobox/listbox semantics. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { stack } from '../core/stack';
import { engine } from '../core/engine';
import { flight } from '../core/flight';
import { view } from '../core/view';
import { clamp } from '../core/util';
import { app } from '../app/controller';
import { useRevision } from '../app/store';
import { Toggle } from '../ui/controls';
import { protoActions, useProtoSelector } from './protoState';

const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function trapDialogTab(dialog: HTMLElement | null, e: ReactKeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'Tab' || !dialog) return;
  const nodes = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SEL))
    .filter((el) => el.offsetParent !== null);
  if (!nodes.length) { e.preventDefault(); return; }
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (e.shiftKey) {
    if (!active || active === first || !dialog.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (!active || active === last || !dialog.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

interface PaletteCmd {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

function CommandPalette() {
  const rev = useRevision();
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLLIElement | null>>([]);

  useEffect(() => {
    flight.keys.clear();
    const prev = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      if (prev && prev.isConnected) prev.focus();
    };
  }, []);

  const commands = useMemo<PaletteCmd[]>(() => {
    void rev;
    const list: PaletteCmd[] = [
      { id: 'play', label: engine.playing ? 'Stop Playback' : 'Start Playback', hint: 'Space', run: () => { void app.togglePlay(); } },
      { id: 'new-phrase', label: 'New Phrase Now', hint: 'N', run: () => app.newPhrase() },
      { id: 'queue-phrase', label: 'Queue New Phrase (Next Phrase)', hint: '⇧N', run: () => app.queuePhrase() },
      { id: 'keep', label: 'Keep Snapshot in Next Free Slot', hint: 'K', run: () => app.keep() },
      { id: 'undo', label: 'Undo', hint: '⌘Z', run: () => app.undo() },
      { id: 'redo', label: 'Redo', hint: '⇧⌘Z', run: () => app.redo() },
      { id: 'fly', label: flight.on ? 'Land Flight' : 'Enter 3D Flight', hint: 'F', run: () => app.toggleFlight() },
      { id: 'teleport', label: 'Teleport to Random Spot in Belt', hint: 'T', run: () => app.teleportFlight() },
      { id: 'seq-toggle', label: flight.seqOn ? 'Disengage Teleport Sequencer' : 'Engage Teleport Sequencer', hint: 'J', run: () => app.toggleFlightSeq() },
      { id: 'seq-reroll', label: 'New Teleport Sequence (Re-roll)', hint: '⇧J', run: () => app.rerollFlightSeq() },
      { id: 'seq-warp', label: `Sequencer Warp: Switch to ${flight.seqTransition === 'glide' ? 'JUMP' : 'GLIDE'}`, hint: 'G', run: () => app.toggleSeqTransition() },
      { id: 'extrude-toggle', label: view.extrudeTarget > 0 ? 'Flatten 3D Belt Extrusion' : 'Enable 3D Belt Extrusion', hint: 'B', run: () => app.toggleExtrude() },
      { id: 'extrude-cycle', label: 'Cycle 3D Belt Shape', hint: '⇧B', run: () => app.cycleExtrudeShape() },
      { id: 'extrude-belt', label: 'Set 3D Belt Shape: BELT', run: () => app.setExtrudeShape('belt') },
      { id: 'extrude-helix', label: 'Set 3D Belt Shape: HELIX', run: () => app.setExtrudeShape('helix') },
      { id: 'extrude-strata', label: 'Set 3D Belt Shape: STRATA', run: () => app.setExtrudeShape('strata') },
      { id: 'inspector', label: app.panelHidden ? 'Open Inspector' : 'Close Inspector', hint: 'I / P', run: () => app.togglePanel() },
      { id: 'tool-orbit', label: 'Stage Tool: ORBIT (Drag Camera)', run: () => protoActions.setStageTool('orbit') },
      { id: 'tool-edit', label: 'Stage Tool: EDIT (Paint Chips)', run: () => protoActions.setStageTool('edit') },
      { id: 'tool-fx', label: 'Stage Tool: FX (Cycle Chip FX)', run: () => protoActions.setStageTool('fx') },
      { id: 'tab-layer', label: 'Inspector: LAYER Controls', run: () => { protoActions.setTab('layer'); protoActions.setLayerView('controls'); app.setPanelHidden(false); } },
      { id: 'tab-matrix', label: 'Inspector: LAYER 2D Plate Matrix', run: () => { protoActions.setTab('layer'); protoActions.setLayerView('matrix'); app.setPanelHidden(false); } },
      { id: 'tab-map', label: 'Inspector: LAYER Fragment Map', run: () => { protoActions.setTab('layer'); protoActions.setLayerView('map'); app.setPanelHidden(false); } },
      { id: 'tab-mix', label: 'Inspector: MIX & Spatial', run: () => { protoActions.setTab('mix'); app.setPanelHidden(false); } },
      { id: 'tab-sounds', label: 'Inspector: SOUNDS Library', run: () => { protoActions.setTab('sounds'); app.setPanelHidden(false); } },
      { id: 'tab-output', label: 'Inspector: OUTPUT & Export', run: () => { protoActions.setTab('output'); app.setPanelHidden(false); } },
      { id: 'hold', label: 'Toggle Hold on Selected Layer', hint: 'H', run: () => app.toggleHold() },
      { id: 'mute', label: 'Toggle Mute on Selected Layer', hint: 'M', run: () => app.toggleMute() },
      { id: 'solo', label: 'Toggle Solo on Selected Layer', run: () => app.toggleSolo() },
      { id: 'regen', label: 'Regenerate Selected Layer', hint: 'R', run: () => app.regen() },
      { id: 'regen-all', label: 'Regenerate All Unheld Layers', hint: '⇧R', run: () => app.regenAll() },
      { id: 'mutate-all', label: 'Mutate All Unheld Layers', hint: '⇧M', run: () => app.mutateAll() },
      { id: 'split', label: `Switch View Mode (${view.mode === 'ORBIT' ? 'SPLIT' : 'ORBIT'})`, hint: 'S', run: () => app.toggleMode() },
      { id: 'auto-orbit', label: 'Toggle Auto-Orbit', hint: 'O', run: () => app.toggleOrbit() },
      { id: 'shortcuts-modal', label: 'Show Keyboard Shortcuts Help', hint: '?', run: () => protoActions.setHelpOpen(true) },
    ];
    stack.plates.forEach((p, i) => {
      list.push({ id: `sel-${i}`, label: `Select Layer ${p.name}`, hint: String(i + 1), run: () => app.select(i) });
    });
    stack.STYLE_NAMES.forEach((s) => {
      list.push({ id: `style-${s}`, label: `Set Phrase Style: ${s.toUpperCase()}`, run: () => app.setStyle(s) });
    });
    return list;
  }, [rev]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => c.label.toLowerCase().includes(q) || (c.hint?.toLowerCase().includes(q) ?? false));
  }, [commands, query]);

  const safeIdx = filtered.length ? clamp(idx, 0, filtered.length - 1) : 0;
  const activeOptionId = filtered[safeIdx] ? `proto-pal-opt-${filtered[safeIdx].id}` : undefined;

  useEffect(() => {
    const el = itemRefs.current[safeIdx];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [safeIdx, filtered.length]);

  const exec = (cmd: PaletteCmd | undefined) => {
    if (!cmd) return;
    protoActions.setPaletteOpen(false);
    cmd.run();
  };

  const onDialogKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') return;
    if (e.key === 'Escape') return;
    e.stopPropagation();
    if (e.key === 'Tab') {
      trapDialogTab(dialogRef.current, e);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length) setIdx((safeIdx + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length) setIdx((safeIdx - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      if (document.activeElement === inputRef.current) {
        e.preventDefault();
        exec(filtered[safeIdx]);
      }
    }
  };

  return (
    <div
      className="proto-modal-backdrop"
      onMouseDown={(e) => { if (e.target === e.currentTarget) protoActions.setPaletteOpen(false); }}
    >
      <div
        ref={dialogRef}
        id="proto-palette"
        className="proto-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proto-palette-title"
        onKeyDown={onDialogKeyDown}
      >
        <div className="proto-dialog-head">
          <h2 id="proto-palette-title">COMMAND PALETTE</h2>
          <div className="proto-dialog-actions">
            <button type="button" onClick={() => protoActions.setHelpOpen(true)}>? SHORTCUTS</button>
            <button type="button" aria-label="Close command palette" onClick={() => protoActions.setPaletteOpen(false)}>✕</button>
          </div>
        </div>
        <input
          ref={inputRef}
          id="proto-palette-input"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls="proto-palette-list"
          aria-activedescendant={activeOptionId}
          className="proto-palette-input"
          placeholder="Type a command, layer, style, or tool…"
          aria-label="Search commands"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setIdx(0); }}
        />
        <ul id="proto-palette-list" className="proto-palette-list" role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <li className="proto-palette-empty">No matching commands</li>
          ) : (
            filtered.map((cmd, i) => (
              <li
                key={cmd.id}
                ref={(el) => { itemRefs.current[i] = el; }}
                id={`proto-pal-opt-${cmd.id}`}
                role="option"
                aria-selected={i === safeIdx ? 'true' : 'false'}
                className={'proto-palette-item' + (i === safeIdx ? ' sel' : '')}
                onMouseEnter={() => setIdx(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => exec(cmd)}
              >
                <span>{cmd.label}</span>
                {cmd.hint && <kbd>{cmd.hint}</kbd>}
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}

function ShortcutsModal() {
  useRevision();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    flight.keys.clear();
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (prev && prev.isConnected) prev.focus();
    };
  }, []);

  const onDialogKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') return;
    if (e.key === 'Escape') return;
    e.stopPropagation();
    if (e.key === 'Tab') trapDialogTab(dialogRef.current, e);
  };

  return (
    <div
      className="proto-modal-backdrop"
      onMouseDown={(e) => { if (e.target === e.currentTarget) protoActions.setHelpOpen(false); }}
    >
      <div
        ref={dialogRef}
        id="proto-help"
        className="proto-dialog proto-help-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proto-help-title"
        onKeyDown={onDialogKeyDown}
      >
        <div className="proto-dialog-head">
          <h2 id="proto-help-title">SHORTCUTS &amp; GESTURES</h2>
          <button ref={closeRef} type="button" aria-label="Close shortcuts" onClick={() => protoActions.setHelpOpen(false)}>✕</button>
        </div>
        <div className="proto-help-grid">
          <section>
            <h3>PERFORMANCE</h3>
            <ul>
              <li><kbd>Space</kbd> Play / Stop</li>
              <li><kbd>N</kbd> / <kbd>⇧N</kbd> New phrase (now / next phrase)</li>
              <li><kbd>K</kbd> Keep snapshot to slot</li>
              <li><kbd>⌘Z</kbd> / <kbd>⇧⌘Z</kbd> Undo / Redo</li>
              <li><kbd>I</kbd> / <kbd>P</kbd> Toggle Inspector</li>
              <li><kbd>⌘K</kbd> / <kbd>/</kbd> Command Palette</li>
              <li><kbd>?</kbd> This help overlay</li>
            </ul>
          </section>
          <section>
            <h3>LAYERS &amp; STAGE</h3>
            <ul>
              <li><kbd>1–7</kbd> Select plate LYR.0–LYR.6</li>
              <li><kbd>H</kbd> Hold · <kbd>M</kbd> Mute · <kbd>R</kbd> Regen</li>
              <li><kbd>⇧R</kbd> Regen all · <kbd>⇧M</kbd> Mutate all</li>
              <li><kbd>S</kbd> Orbit/Split · <kbd>O</kbd> Auto-orbit</li>
              <li><b>Layer pill</b>: click select, re-click inspect, drag level</li>
              <li><b>EDIT tool</b>: click or drag-paint cells; right-click FX</li>
              <li><b>ORBIT</b>: <kbd>⇧</kbd>+click chip, <kbd>⌥</kbd>+click FX</li>
              <li><b>Orbit fallback</b>: middle-drag, <kbd>⇧</kbd>/<kbd>⌥</kbd>+drag, or empty space</li>
            </ul>
          </section>
          <section>
            <h3>STAGE KEYBOARD &amp; FLIGHT</h3>
            <ul>
              <li><kbd>Arrows</kbd> Move cell cursor · <kbd>PgUp/Dn</kbd> Plate</li>
              <li><kbd>Enter</kbd> / <kbd>⇧Enter</kbd> Toggle chip / Cycle FX</li>
              <li><kbd>[ ]</kbd> Orbit · <kbd>- =</kbd> Zoom · <kbd>0</kbd> Reset view</li>
              <li><kbd>F</kbd> Fly / Land · <kbd>C</kbd> Autopilot / Manual</li>
              <li><kbd>T</kbd> Teleport to random belt spot</li>
              <li><kbd>J</kbd> / <kbd>⇧J</kbd> Teleport sequencer / new sequence</li>
              <li><kbd>G</kbd> Sequencer warp: JUMP / GLIDE</li>
              <li><kbd>B</kbd> / <kbd>⇧B</kbd> 3D belt extrusion / shape</li>
              <li><kbd>W A S D Q E</kbd> Steer · <kbd>⇧</kbd> Boost · <kbd>X</kbd> Brake</li>
              <li><kbd>Esc</kbd> Close overlay or land flight</li>
            </ul>
          </section>
        </div>
        <div className="proto-help-foot">
          <Toggle
            id="proto-help-shortcuts"
            on={app.shortcuts}
            onClick={() => app.toggleShortcuts()}
          >
            {`SINGLE-KEY SHORTCUTS: ${app.shortcuts ? 'ON' : 'OFF'}`}
          </Toggle>
        </div>
      </div>
    </div>
  );
}

/** Isolated overlay subscriber so toggling modals never re-renders ProtoApp's main tree. */
export function ProtoOverlays() {
  const paletteOpen = useProtoSelector((s) => s.paletteOpen);
  const helpOpen = useProtoSelector((s) => s.helpOpen);
  return (
    <>
      {paletteOpen && <CommandPalette />}
      {helpOpen && <ShortcutsModal />}
    </>
  );
}
