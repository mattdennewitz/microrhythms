/* Prototype stack canvas: extends Stage interaction with ORBIT / EDIT / FX tool modes,
 * single-polarity de-flickered drag-paint, right-click FX cycle, orbit fallbacks,
 * flight look override, and shared classic keyboard/wheel parity. */
import { useEffect, useRef } from 'react';
import { engine } from '../core/engine';
import { history } from '../core/history';
import { flight } from '../core/flight';
import { view, type PickHit } from '../core/view';
import { app } from '../app/controller';
import { notify } from '../app/store';
import { startLoop } from '../app/loop';
import { handleStageKeyDown, handleStageWheel } from '../ui/shared';
import { useProtoSelector, type StageTool } from './protoState';

type DragMode = 'orbit' | 'flight-look' | 'edit-paint' | 'fx-click';

interface DownState {
  id: number;
  button: number;
  x: number;
  y: number;
  lx: number;
  ly: number;
  yaw: number;
  pitch: number;
  moved: boolean;
  mode: DragMode;
  downHit: PickHit | null;
  paintSteps: number;
  paintTracks: number;
  polarity: boolean | null;
  undoPushed: boolean;
  visited: Set<string>;
}

export function ProtoStage() {
  const ref = useRef<HTMLCanvasElement>(null);
  const stageTool = useProtoSelector((s) => s.stageTool);
  const toolRef = useRef<StageTool>(stageTool);
  toolRef.current = stageTool;

  useEffect(() => {
    const cv = ref.current!;
    const stopLoop = startLoop(cv);
    const V = view;
    const ac = new AbortController();
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      opts?: AddEventListenerOptions,
    ) => cv.addEventListener(type, fn, { signal: ac.signal, ...opts });

    let down: DownState | null = null;

    const cancelDrag = () => {
      if (!down) return;
      const id = down.id;
      down = null;
      cv.classList.remove('dragging');
      if (cv.hasPointerCapture(id)) cv.releasePointerCapture(id);
    };

    const paintCell = (d: DownState, hit: PickHit | null) => {
      if (!hit || !hit.inAnnulus || !d.downHit) return;
      const p = hit.plate;
      // Lock 3D drag-paint to the starting plate & dimensions so drags never bleed through to background discs
      if (p !== d.downHit.plate || p.steps !== d.paintSteps || p.tracks !== d.paintTracks) return;
      const visitKey = `${p.index}:${hit.track}:${hit.sector}`;
      if (d.visited.has(visitKey)) return;
      d.visited.add(visitKey);

      const cellKey = hit.track * p.steps + hit.sector;
      const hasChip = p.chips.some((c) => c.key === cellKey);
      if (d.polarity === null) d.polarity = !hasChip;
      if (!d.undoPushed) {
        history.push('chip paint');
        d.undoPushed = true;
        app.select(p.index);
      }
      if (hasChip !== d.polarity) {
        p.toggleCell(hit.track, hit.sector);
        notify();
      }
    };

    window.addEventListener('blur', cancelDrag, { signal: ac.signal });

    on('pointerdown', (e) => {
      if (e.pointerType === 'touch' && !e.isPrimary) { cancelDrag(); return; }
      if (!e.isPrimary || (e.button !== 0 && e.button !== 1) || down) return;
      if (e.button === 1) e.preventDefault();

      const tool = toolRef.current;
      const tv = engine.playing ? engine.visualTime() : 0;
      const hit = V.pick(e.clientX, e.clientY, tv, engine.playing);

      let mode: DragMode = 'orbit';
      if (flight.on) {
        mode = 'flight-look';
      } else if (e.button === 1 || e.shiftKey || e.altKey || tool === 'orbit') {
        mode = 'orbit';
      } else if (tool === 'edit') {
        mode = hit && hit.inAnnulus ? 'edit-paint' : 'orbit';
      } else if (tool === 'fx') {
        mode = hit && hit.inAnnulus ? 'fx-click' : 'orbit';
      }

      down = {
        id: e.pointerId,
        button: e.button,
        x: e.clientX,
        y: e.clientY,
        lx: e.clientX,
        ly: e.clientY,
        yaw: V.dragYaw,
        pitch: V.dragPitch,
        moved: false,
        mode,
        downHit: hit,
        paintSteps: hit ? hit.plate.steps : 0,
        paintTracks: hit ? hit.plate.tracks : 0,
        polarity: null,
        undoPushed: false,
        visited: new Set<string>(),
      };
      cv.focus({ preventScroll: true });
      cv.setPointerCapture(e.pointerId);
    });

    on('pointermove', (e) => {
      const tv = engine.playing ? engine.visualTime() : 0;
      if (down && e.pointerId === down.id) {
        const dx = e.clientX - down.x;
        const dy = e.clientY - down.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) {
          if (!down.moved) {
            down.moved = true;
            if (down.mode === 'orbit' || down.mode === 'flight-look') cv.classList.add('dragging');
            if (down.mode === 'edit-paint') paintCell(down, down.downHit);
          }
        }
        if (!down.moved) return;

        if (flight.on || down.mode === 'flight-look') {
          flight.look((e.clientX - down.lx) * 0.004, -(e.clientY - down.ly) * 0.004);
          notify();
          down.lx = e.clientX;
          down.ly = e.clientY;
          return;
        }
        if (down.mode === 'edit-paint') {
          const hit = V.pick(e.clientX, e.clientY, tv, engine.playing);
          V.hover = hit && hit.chip ? { plate: hit.plate, chip: hit.chip } : null;
          V.hoverHit = hit;
          paintCell(down, hit);
          return;
        }
        if (down.mode === 'orbit') {
          V.dragYaw = down.yaw - dx * 0.005;
          V.dragPitch = down.pitch + dy * 0.004;
          notify();
        }
        return;
      }

      if (e.pointerType === 'touch') return;
      const hit = V.pick(e.clientX, e.clientY, tv, engine.playing);
      V.hover = hit && hit.chip ? { plate: hit.plate, chip: hit.chip } : null;
      V.hoverHit = hit;
      cv.classList.toggle('pointing', !!hit);
    });

    on('pointerup', (e) => {
      if (!down || e.pointerId !== down.id) return;
      const d = down;
      down = null;
      cv.classList.remove('dragging');
      if (cv.hasPointerCapture(e.pointerId)) cv.releasePointerCapture(e.pointerId);

      if (d.button === 1) return;
      if (d.moved) return;

      const tv = engine.playing ? engine.visualTime() : 0;
      const hit = V.pick(e.clientX, e.clientY, tv, engine.playing);
      if (!hit) return;

      const tool = toolRef.current;
      if (e.altKey && hit.chip) {
        history.push('chip fx');
        const fx = hit.plate.cycleFx(hit.chip);
        app.toast(`${hit.plate.name} · T${hit.track} S${hit.sector} → ${fx || 'no fx'}`);
        app.select(hit.plate.index);
        return;
      }
      if (e.shiftKey && hit.inAnnulus) {
        history.push('chip');
        const added = hit.plate.toggleCell(hit.track, hit.sector);
        app.toast(`${hit.plate.name} · chip ${added ? 'added' : 'removed'} at T${hit.track} S${hit.sector}`);
        app.select(hit.plate.index);
        return;
      }

      if (!flight.on && tool === 'edit' && hit.inAnnulus) {
        history.push('chip');
        const added = hit.plate.toggleCell(hit.track, hit.sector);
        app.toast(`${hit.plate.name} · chip ${added ? 'added' : 'removed'} at T${hit.track} S${hit.sector}`);
      } else if (!flight.on && tool === 'fx' && hit.chip) {
        history.push('chip fx');
        const fx = hit.plate.cycleFx(hit.chip);
        app.toast(`${hit.plate.name} · T${hit.track} S${hit.sector} → ${fx || 'no fx'}`);
      }
      app.select(hit.plate.index);
    });

    on('contextmenu', (e) => {
      const tool = toolRef.current;
      if (flight.on || (tool !== 'edit' && tool !== 'fx')) return;
      e.preventDefault();
      const tv = engine.playing ? engine.visualTime() : 0;
      const hit = V.pick(e.clientX, e.clientY, tv, engine.playing);
      if (hit?.chip) {
        history.push('chip fx');
        const fx = hit.plate.cycleFx(hit.chip);
        app.toast(`${hit.plate.name} · T${hit.track} S${hit.sector} → ${fx || 'no fx'}`);
        app.select(hit.plate.index);
      } else if (hit) {
        app.select(hit.plate.index);
      }
    });

    on('pointercancel', (e) => { if (down?.id === e.pointerId) cancelDrag(); });
    on('lostpointercapture', (e) => { if (down?.id === e.pointerId) cancelDrag(); });
    on('pointerleave', () => {
      if (!down) { V.hover = null; V.hoverHit = null; cv.classList.remove('pointing'); }
    });
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' && down && e.pointerId !== down.id) cancelDrag();
    }, { signal: ac.signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) cancelDrag(); }, { signal: ac.signal });

    on('wheel', handleStageWheel, { passive: false });

    on('dblclick', () => {
      if (!flight.on && toolRef.current === 'orbit') {
        V.dragYaw = 0; V.dragPitch = 0; V.zoom = 1; notify();
      }
    });

    on('focus', () => app.syncCell(true));
    on('blur', () => app.clearCell());
    on('keydown', handleStageKeyDown);

    return () => {
      cancelDrag();
      ac.abort();
      stopLoop();
      app.clearCell();
      V.hoverHit = null;
    };
  }, []);

  return (
    <canvas
      id="stage"
      ref={ref}
      className={`tool-${stageTool}`}
      tabIndex={0}
      role="application"
      aria-roledescription="rhythm stack"
      aria-label="Orbital stack. Arrow keys move a cell cursor on the selected plate, Page Up and Page Down change plate, Enter adds or removes a chip, Shift+Enter cycles its FX, square brackets orbit, minus and equals zoom, 0 resets the view. In flight, arrows look around."
      aria-describedby="proto-hover"
    />
  );
}
