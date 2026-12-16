/* The stack canvas: orbit/zoom by pointer, pick and edit chips, keyboard cell cursor.
 * The canvas is focusable: arrows move a cell cursor on the selected plate
 * (PageUp/PageDown change plate), Enter toggles a chip, Shift+Enter cycles its FX,
 * [ ] orbit, - = zoom, 0 resets the view. In flight, arrows look around. */
import { useEffect, useRef } from 'react';
import { engine } from '../core/engine';
import { history } from '../core/history';
import { flight } from '../core/flight';
import { view } from '../core/view';
import { app } from '../app/controller';
import { notify } from '../app/store';
import { startLoop } from '../app/loop';
import { handleStageKeyDown, handleStageWheel } from './shared';

export function Stage() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current!;
    const stopLoop = startLoop(cv);
    const V = view;
    const ac = new AbortController();
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) =>
      cv.addEventListener(type, fn, { signal: ac.signal, ...opts });

    // ---- pointer: drag to orbit (look, in flight), click to select / edit
    let down: { id: number; x: number; y: number; lx: number; ly: number; yaw: number; pitch: number; moved: boolean } | null = null;
    const cancelDrag = () => {
      if (!down) return;
      const id = down.id;
      down = null;
      cv.classList.remove('dragging');
      if (cv.hasPointerCapture(id)) cv.releasePointerCapture(id);
    };
    on('pointerdown', (e) => {
      if (e.pointerType === 'touch' && !e.isPrimary) { cancelDrag(); return; }
      if (!e.isPrimary || e.button !== 0 || down) return;
      down = { id: e.pointerId, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, yaw: V.dragYaw, pitch: V.dragPitch, moved: false };
      cv.focus({ preventScroll: true });
      cv.setPointerCapture(e.pointerId);
    });
    on('pointermove', (e) => {
      if (down && e.pointerId === down.id) {
        const dx = e.clientX - down.x, dy = e.clientY - down.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) { down.moved = true; cv.classList.add('dragging'); }
        if (!down.moved) return;
        if (flight.on) {
          flight.look((e.clientX - down.lx) * 0.004, -(e.clientY - down.ly) * 0.004);
          notify();
          down.lx = e.clientX; down.ly = e.clientY;
          return;
        }
        V.dragYaw = down.yaw - dx * 0.005;
        V.dragPitch = down.pitch + dy * 0.004;
        notify();
        return;
      }
      if (e.pointerType === 'touch') return;
      const hit = V.pick(e.clientX, e.clientY, engine.visualTime(), engine.playing);
      V.hover = hit && hit.chip ? { plate: hit.plate, chip: hit.chip } : null;
      V.hoverHit = hit;
      cv.classList.toggle('pointing', !!hit);
    });
    on('pointerup', (e) => {
      if (!down || e.pointerId !== down.id) return;
      cv.classList.remove('dragging');
      if (!down.moved) {
        const hit = V.pick(e.clientX, e.clientY, engine.visualTime(), engine.playing);
        if (hit) {
          if (e.altKey && hit.chip) {
            history.push('chip fx');
            const fx = hit.plate.cycleFx(hit.chip);
            app.toast(`${hit.plate.name} · T${hit.track} S${hit.sector} → ${fx || 'no fx'}`);
          } else if (e.shiftKey && hit.inAnnulus) {
            history.push('chip');
            const added = hit.plate.toggleCell(hit.track, hit.sector);
            app.toast(`${hit.plate.name} · chip ${added ? 'added' : 'removed'} at T${hit.track} S${hit.sector}`);
          }
          app.select(hit.plate.index);
        }
      }
      down = null;
    });
    on('pointercancel', (e) => { if (down?.id === e.pointerId) cancelDrag(); });
    on('lostpointercapture', (e) => { if (down?.id === e.pointerId) cancelDrag(); });
    on('pointerleave', () => {
      if (!down) { V.hover = null; V.hoverHit = null; cv.classList.remove('pointing'); }
    });
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' && down && e.pointerId !== down.id) cancelDrag();
    }, { signal: ac.signal });
    window.addEventListener('blur', cancelDrag, { signal: ac.signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) cancelDrag(); }, { signal: ac.signal });
    on('wheel', handleStageWheel, { passive: false });
    on('dblclick', () => { if (!flight.on) { V.dragYaw = 0; V.dragPitch = 0; V.zoom = 1; notify(); } });

    // ---- keyboard cell cursor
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
    <canvas id="stage" ref={ref} tabIndex={0} role="application" aria-roledescription="rhythm stack"
      aria-label="Orbital stack. Arrow keys move a cell cursor on the selected plate, Page Up and Page Down change plate, Enter adds or removes a chip, Shift+Enter cycles its FX, square brackets orbit, minus and equals zoom, 0 resets the view. In flight, arrows look around."
      aria-describedby="hud-tr" />
  );
}
