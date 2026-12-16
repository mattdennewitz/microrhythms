/* Top performance bar: Transport, scrubbable/editable BpmPill, Phrase/Style/Keep/Undo,
 * Flight/StageTool/Inspector/Palette controls. Tracks its own bottom edge via
 * ResizeObserver -> `--proto-topbar-bottom` so wrapped bars never overlap HoverPill or Toast. */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { stack } from '../core/stack';
import { engine } from '../core/engine';
import { history } from '../core/history';
import { flight } from '../core/flight';
import { clamp, pad } from '../core/util';
import { app } from '../app/controller';
import { notify, onFrame } from '../app/store';
import { Toggle, usePressable } from '../ui/controls';
import { KeepSlot } from '../ui/shared';
import { protoActions, useProtoSelector } from './protoState';

function BpmPill() {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(Math.round(engine.bpm)));
  const inputRef = useRef<HTMLInputElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const dragRef = useRef<{ id: number; x: number; y: number; start: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const skipBlurCommit = useRef(false);
  const lastResetAt = useRef(0);

  useEffect(() => {
    if (editing) {
      skipBlurCommit.current = false;
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      btnRef.current?.focus();
    }
  }, [editing]);

  useEffect(() => {
    const cancel = () => { dragRef.current = null; };
    const onVis = () => { if (document.hidden) cancel(); };
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const commit = (val: string) => {
    if (skipBlurCommit.current) {
      skipBlurCommit.current = false;
      setEditing(false);
      return;
    }
    skipBlurCommit.current = true;
    const n = parseFloat(val);
    if (!Number.isNaN(n)) {
      const next = clamp(Math.round(n), 40, 200);
      setDraft(String(next));
      engine.setBpm(next);
      notify();
    }
    setEditing(false);
  };

  // Tempo lives on `engine.bpm`, not `stack.snapshot()`, so resetting tempo must NOT
  // push a phantom stack history entry that wipes redo history or clears `app.activeSlot`.
  const reset112 = () => {
    skipBlurCommit.current = true;
    lastResetAt.current = performance.now();
    if (editing) restoreFocus.current = true;
    setDraft('112');
    setEditing(false);
    engine.setBpm(112);
    notify();
  };

  const bpm = Math.round(engine.bpm);

  if (editing) {
    return (
      <input
        ref={inputRef}
        id="proto-bpm"
        type="number"
        className="proto-bpm-input"
        min={40}
        max={200}
        step={1}
        aria-label="Tempo BPM"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onMouseDown={(e) => {
          if (e.detail >= 2) {
            e.preventDefault();
            reset112();
          }
        }}
        onDoubleClick={(e) => {
          e.preventDefault();
          reset112();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); restoreFocus.current = true; commit(draft); }
          else if (e.key === 'Escape') { e.preventDefault(); skipBlurCommit.current = true; restoreFocus.current = true; setEditing(false); }
        }}
        onBlur={() => commit(draft)}
      />
    );
  }

  return (
    <button
      ref={btnRef}
      id="proto-bpm"
      type="button"
      className="proto-bpm"
      role="spinbutton"
      aria-label="Tempo"
      aria-valuemin={40}
      aria-valuemax={200}
      aria-valuenow={bpm}
      aria-valuetext={`${bpm} BPM`}
      title="Tempo: drag to scrub, click to type, double-click to reset (112 BPM)"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        suppressClick.current = false;
        lastResetAt.current = 0;
        dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: engine.bpm, moved: false };
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }}
      onPointerMove={(e) => {
        const d = dragRef.current;
        if (!d || d.id !== e.pointerId) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true;
        if (d.moved) {
          const next = clamp(Math.round(d.start + (dx - dy) * 0.5), 40, 200);
          if (Math.round(engine.bpm) !== next) {
            engine.setBpm(next);
            notify();
          }
        }
      }}
      onPointerUp={(e) => {
        const d = dragRef.current;
        if (!d || d.id !== e.pointerId) return;
        if (d.moved) suppressClick.current = true;
        dragRef.current = null;
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        } catch { /* ignore */ }
      }}
      onPointerCancel={() => { dragRef.current = null; }}
      onLostPointerCapture={() => { dragRef.current = null; }}
      onDoubleClick={(e) => {
        e.preventDefault();
        reset112();
      }}
      onClick={(e) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          return;
        }
        if (e.detail >= 2) {
          reset112();
          return;
        }
        if (performance.now() - lastResetAt.current < 80) {
          return;
        }
        setDraft(String(Math.round(engine.bpm)));
        setEditing(true);
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 5 : 1;
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
          e.preventDefault();
          engine.setBpm(clamp(bpm + step, 40, 200));
          notify();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
          e.preventDefault();
          engine.setBpm(clamp(bpm - step, 40, 200));
          notify();
        } else if (e.key === 'Home') {
          e.preventDefault();
          engine.setBpm(40);
          notify();
        } else if (e.key === 'End') {
          e.preventDefault();
          engine.setBpm(200);
          notify();
        }
      }}
    >
      {`${bpm} BPM`}
    </button>
  );
}

export function TopBar() {
  const stageTool = useProtoSelector((s) => s.stageTool);
  const styleMenuOpen = useProtoSelector((s) => s.styleMenuOpen);
  const headerRef = useRef<HTMLElement>(null);
  const posRef = useRef<HTMLSpanElement>(null);
  const styleWrapRef = useRef<HTMLDivElement>(null);
  const styleBtnRef = useRef<HTMLButtonElement>(null);
  const styleItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const wasStyleOpen = useRef(false);
  const skipStyleRestore = useRef(false);
  const openStyleFocusLast = useRef(false);
  const phrase = usePressable((e) => (e.shiftKey ? app.queuePhrase() : app.newPhrase()), () => app.queuePhrase());

  // Track TopBar bottom edge dynamically so HoverPill and Toast never overlap wrapped bars
  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    let lastBottom = -1;
    const syncBottom = () => {
      const root = document.getElementById('proto-app');
      if (!root) return;
      const bottom = Math.ceil(header.getBoundingClientRect().bottom);
      if (bottom !== lastBottom) {
        lastBottom = bottom;
        root.style.setProperty('--proto-topbar-bottom', `${bottom}px`);
      }
    };
    syncBottom();
    const ro = new ResizeObserver(syncBottom);
    ro.observe(header);
    window.addEventListener('resize', syncBottom);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', syncBottom);
    };
  }, []);

  useEffect(() => {
    let last = '';
    return onFrame((tv) => {
      const el = posRef.current;
      if (!el) return;
      const B = engine.songBeat(tv);
      const bar = Math.floor(B / 4);
      const beat = Math.floor(B % 4) + 1;
      const inPh = (bar % stack.phraseBars) + 1;
      const phr = Math.floor(bar / stack.phraseBars) + 1;
      const next = `${pad(inPh, 2)}.${beat}/${pad(stack.phraseBars, 2)} · P${pad(phr, 2)}`;
      if (next !== last) {
        last = next;
        el.textContent = next;
      }
    });
  }, []);

  // Style menu outside-click dismissal, initial focus into menu, and focus restoration
  useEffect(() => {
    if (styleMenuOpen) {
      flight.keys.clear();
      wasStyleOpen.current = true;
      skipStyleRestore.current = false;
      const focusIdx = openStyleFocusLast.current
        ? stack.STYLE_NAMES.length - 1
        : Math.max(0, stack.STYLE_NAMES.indexOf(stack.style));
      openStyleFocusLast.current = false;
      styleItemRefs.current[focusIdx]?.focus();
      const onPointerDown = (e: PointerEvent) => {
        if (styleWrapRef.current && !styleWrapRef.current.contains(e.target as Node)) {
          skipStyleRestore.current = true;
          protoActions.setStyleMenuOpen(false);
        }
      };
      window.addEventListener('pointerdown', onPointerDown);
      return () => window.removeEventListener('pointerdown', onPointerDown);
    }
    if (wasStyleOpen.current) {
      wasStyleOpen.current = false;
      const skip = skipStyleRestore.current;
      skipStyleRestore.current = false;
      if (!skip) {
        const active = document.activeElement;
        if (!active || active === document.body || styleWrapRef.current?.contains(active)) {
          styleBtnRef.current?.focus();
        }
      }
    }
    return undefined;
  }, [styleMenuOpen]);

  const onStyleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = styleItemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el));
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      items[idx < 0 ? 0 : (idx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      items[idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      skipStyleRestore.current = true;
      // Anchor native Tab navigation to the menu trigger before unmounting the menu
      styleBtnRef.current?.focus();
      protoActions.setStyleMenuOpen(false);
    }
  };

  return (
    <header id="proto-topbar" className="proto-topbar" ref={headerRef}>
      <div className="proto-bar-group">
        <span className="proto-brand" aria-hidden="true">ORBITAL</span>
        <Toggle id="btn-play" className="primary" on={engine.playing} onClick={() => app.togglePlay()}>
          {engine.playing ? '■ STOP' : '▶ PLAY'}
        </Toggle>
        <BpmPill />
        <span id="proto-pos" className="proto-pos" ref={posRef} aria-label="Phrase position">01.1/08 · P01</span>
      </div>

      <div className="proto-bar-group">
        <button
          id="btn-new-phrase"
          type="button"
          className={'primary' + (engine.pendingOf('phrase') ? ' queued' : '')}
          {...phrase}
          title="New phrase for unheld plates (N). Shift-click or hold: next phrase line."
        >
          NEW PHRASE
        </button>
        <div className="proto-style-wrap" ref={styleWrapRef}>
          <button
            ref={styleBtnRef}
            id="proto-style-btn"
            type="button"
            aria-haspopup="menu"
            aria-expanded={styleMenuOpen ? 'true' : 'false'}
            aria-controls={styleMenuOpen ? 'proto-style-menu' : undefined}
            title="Phrase draw style"
            onClick={() => protoActions.toggleStyleMenu()}
            onKeyDown={(e) => {
              if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !styleMenuOpen) {
                e.preventDefault();
                openStyleFocusLast.current = e.key === 'ArrowUp';
                protoActions.setStyleMenuOpen(true);
              }
            }}
          >
            {`${stack.style.toUpperCase()} ▾`}
          </button>
          {styleMenuOpen && (
            <div
              id="proto-style-menu"
              className="proto-popover"
              role="menu"
              aria-label="Phrase styles"
              onKeyDown={onStyleMenuKeyDown}
            >
              {stack.STYLE_NAMES.map((name, i) => (
                <button
                  key={name}
                  ref={(el) => { styleItemRefs.current[i] = el; }}
                  type="button"
                  role="menuitemradio"
                  aria-checked={stack.style === name ? 'true' : 'false'}
                  className={stack.style === name ? 'on' : undefined}
                  onClick={() => {
                    app.setStyle(name);
                    protoActions.setStyleMenuOpen(false);
                    styleBtnRef.current?.focus();
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>
        <button id="btn-keep" type="button" title="Keep snapshot in next free slot (K)" onClick={() => app.keep()}>
          KEEP
        </button>
        <div className="row keeps" id="proto-keep-row">
          {app.slots.map((_, i) => <KeepSlot key={i} i={i} />)}
        </div>
        <button
          id="btn-undo"
          type="button"
          title="Undo (⌘/Ctrl-Z)"
          aria-label="Undo"
          disabled={!history.past.length}
          onClick={() => app.undo()}
        >
          {`↶${history.past.length ? ' ' + history.past.length : ''}`}
        </button>
        <button
          id="btn-redo"
          type="button"
          title="Redo (⇧⌘/Ctrl-Z)"
          aria-label="Redo"
          disabled={!history.future.length}
          onClick={() => app.redo()}
        >
          ↷
        </button>
      </div>

      <div className="proto-bar-group">
        <Toggle
          id="dock-fly"
          on={flight.on}
          title="Fly / land (F)"
          onClick={() => app.toggleFlight()}
        >
          {flight.on ? '✈ LAND' : '✈ FLY'}
        </Toggle>
        <button
          id="proto-tool-btn"
          type="button"
          className={stageTool !== 'orbit' ? 'on' : undefined}
          title="Cycle stage pointer tool: ORBIT / EDIT (click or drag-paint chips) / FX (cycle chip FX)"
          onClick={() => protoActions.cycleStageTool()}
        >
          {`TOOL: ${stageTool.toUpperCase()}`}
        </button>
        <Toggle
          id="panel-toggle"
          on={!app.panelHidden}
          aria-controls="panel"
          aria-expanded={app.panelHidden ? 'false' : 'true'}
          title="Toggle Inspector (I / P)"
          onClick={() => app.togglePanel()}
        >
          INSPECTOR
        </Toggle>
        <button
          id="proto-palette-btn"
          type="button"
          title="Command Palette (⌘K / /) & Shortcuts (?)"
          onClick={() => protoActions.togglePalette()}
        >
          ⌘K
        </button>
      </div>
    </header>
  );
}
