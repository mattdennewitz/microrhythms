/* Unrolled 2D Canvas2D matrix (up to 96 × 10 = 960 cells) with cached static grid/beat backdrop,
 * cached chip lookup map, cell-centered playhead with spin direction cue, click/single-polarity
 * interpolated drag-paint, right-click/Alt FX cycle, and keyboard cursor sync. */
import { useEffect, useRef } from 'react';
import { stack, type Plate } from '../core/stack';
import { engine } from '../core/engine';
import { history } from '../core/history';
import { view } from '../core/view';
import { TAU, clamp, mod } from '../core/util';
import type { Chip } from '../core/types';
import { app } from '../app/controller';
import { notify, onFrame } from '../app/store';
import { handleCellCursorKey } from '../ui/shared';

interface DragState {
  id: number;
  x: number;
  y: number;
  moved: boolean;
  polarity: boolean | null;
  undoPushed: boolean;
  visited: Set<string>;
  plate: Plate;
  steps: number;
  tracks: number;
  downCell: { track: number; sector: number };
  lastCell: { track: number; sector: number };
}

function drawStaticGrid(
  bg: HTMLCanvasElement,
  W: number,
  H: number,
  cols: number,
  rows: number,
  cycle: number,
  dpr: number,
) {
  bg.width = W;
  bg.height = H;
  const g = bg.getContext('2d');
  if (!g) return;

  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(5, 6, 7, 0.78)';
  g.fillRect(0, 0, W, H);

  const cw = W / cols;
  const ch = H / rows;
  const pad = Math.max(0.5 * dpr, Math.min(2 * dpr, cw * 0.1));

  // Empty-cell backdrop baked once into offscreen canvas
  g.fillStyle = 'rgba(232, 236, 238, 0.045)';
  for (let t = 0; t < rows; t++) {
    const y = (rows - 1 - t) * ch + pad;
    const hh = Math.max(2 * dpr, ch - pad * 2);
    for (let s = 0; s < cols; s++) {
      const x = s * cw + pad;
      const ww = Math.max(1.5 * dpr, cw - pad * 2);
      g.fillRect(x, y, ww, hh);
    }
  }

  // Batched minor grid lines
  g.strokeStyle = 'rgba(232, 236, 238, 0.1)';
  g.lineWidth = Math.max(1, dpr * 0.6);
  g.beginPath();
  for (let s = 1; s < cols; s++) {
    const x = Math.round(s * cw) + 0.5;
    g.moveTo(x, 0);
    g.lineTo(x, H);
  }
  for (let t = 1; t < rows; t++) {
    const y = Math.round(t * ch) + 0.5;
    g.moveTo(0, y);
    g.lineTo(W, y);
  }
  g.stroke();

  // Beat & downbeat markers (derived from cycle beats across cols steps)
  const spb = cycle > 0 ? cols / cycle : 0;
  if (spb >= 1 && cycle >= 1) {
    g.beginPath();
    g.strokeStyle = 'rgba(232, 236, 238, 0.24)';
    g.lineWidth = Math.max(1, dpr * 0.85);
    const totalBeats = Math.floor(cycle + 1e-6);
    for (let b = 1; b < totalBeats; b++) {
      if (b % 4 === 0) continue;
      const x = Math.round(b * spb * cw) + 0.5;
      g.moveTo(x, 0);
      g.lineTo(x, H);
    }
    g.stroke();

    // Downbeat markers (beat 0 + every 4 beats)
    g.beginPath();
    g.strokeStyle = 'rgba(255, 255, 255, 0.42)';
    g.lineWidth = Math.max(1, dpr);
    for (let b = 0; b < totalBeats; b += 4) {
      const x = Math.round(b * spb * cw) + 0.5;
      g.moveTo(x, 0);
      g.lineTo(x, H);
    }
    g.stroke();
  }
}

export function PlateMatrix() {
  const cvRef = useRef<HTMLCanvasElement>(null);
  const infoRef = useRef<HTMLDivElement>(null);
  const hoverCell = useRef<{ track: number; sector: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);

  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    let frame = 0;
    let cssW = 0;
    let lastInfo = '';

    const bg = document.createElement('canvas');
    let bgSig = '';
    let cachedChips: Chip[] | null = null;
    const chipMap = new Map<number, Chip>();

    const syncChipMap = (p: Plate) => {
      if (cachedChips === p.chips) return;
      cachedChips = p.chips;
      chipMap.clear();
      for (let i = 0; i < p.chips.length; i++) {
        const c = p.chips[i];
        chipMap.set(c.key, c);
      }
    };

    const updateInfo = (p: Plate) => {
      const el = infoRef.current;
      if (!el) return;
      const cell = hoverCell.current
        || (view.cursorCell?.plate === p ? { track: view.cursorCell.track, sector: view.cursorCell.sector } : null);
      let txt = `${p.tracks}×${p.steps} (${p.chips.length} CHIPS) · CLICK/DRAG PAINT · RIGHT/ALT FX`;
      if (cell && cell.track < p.tracks && cell.sector < p.steps) {
        const chip = chipMap.get(cell.track * p.steps + cell.sector);
        txt = `T${cell.track} S${cell.sector} · ${chip ? `CHIP${chip.fx ? ' · FX: ' + chip.fx.toUpperCase() : ''}` : 'EMPTY'} · CLICK/DRAG PAINT · RIGHT/ALT FX`;
      }
      if (txt !== lastInfo) {
        lastInfo = txt;
        el.textContent = txt;
      }
    };

    const cancelDrag = () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      try {
        if (cv.hasPointerCapture(d.id)) cv.releasePointerCapture(d.id);
      } catch { /* ignore */ }
    };
    const onVis = () => { if (document.hidden) cancelDrag(); };
    window.addEventListener('blur', cancelDrag);
    document.addEventListener('visibilitychange', onVis);

    const stopFrame = onFrame((tv) => {
      if (app.panelHidden) return;
      frame++;
      if (!cssW || frame % 20 === 0) cssW = cv.clientWidth;
      if (!cssW) return;

      const p = stack.sel;
      syncChipMap(p);
      updateInfo(p);

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cssH = clamp(p.tracks * 20, 120, 220);
      if (cv.style.height !== `${cssH}px`) cv.style.height = `${cssH}px`;
      const W = Math.round(cssW * dpr);
      const H = Math.round(cssH * dpr);
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }

      const g = cv.getContext('2d');
      if (!g) return;

      const cols = p.steps;
      const rows = p.tracks;
      const nextSig = `${W}x${H}|${cols}x${rows}|${p.cycle}|${dpr}`;
      if (bgSig !== nextSig) {
        bgSig = nextSig;
        drawStaticGrid(bg, W, H, cols, rows, p.cycle, dpr);
      }

      g.clearRect(0, 0, W, H);
      g.drawImage(bg, 0, 0);

      const cw = W / cols;
      const ch = H / rows;
      const pad = Math.max(0.5 * dpr, Math.min(2 * dpr, cw * 0.1));
      const hh = Math.max(2 * dpr, ch - pad * 2);
      const ww = Math.max(1.5 * dpr, cw - pad * 2);

      // Draw only active chips (empty cells are already baked into `bg`)
      for (let i = 0; i < p.chips.length; i++) {
        const chip = p.chips[i];
        const x = chip.sector * cw + pad;
        const y = (rows - 1 - chip.track) * ch + pad;
        const k = engine.playing && chip.lastFire <= tv ? Math.exp(-(tv - chip.lastFire) / 0.14) : 0;
        const baseA = 0.28 + 0.45 * p.gainFor(chip);
        const a = Math.min(1, baseA + 0.65 * k);
        if (chip.fx === 'reverse') {
          g.strokeStyle = `rgba(240, 244, 246, ${Math.min(1, a + 0.15)})`;
          g.lineWidth = Math.max(1, 1.2 * dpr);
          g.strokeRect(x + 0.5 * dpr, y + 0.5 * dpr, Math.max(1, ww - dpr), Math.max(1, hh - dpr));
          if (k > 0.05) {
            g.fillStyle = `rgba(255, 255, 255, ${k * 0.7})`;
            g.fillRect(x, y, ww, hh);
          }
        } else if (chip.fx === 'ratchet' || chip.fx === 'stutter') {
          g.fillStyle = `rgba(236, 240, 242, ${a})`;
          const n = Math.min(chip.fxN, Math.max(2, Math.floor(ww / (1.5 * dpr))));
          const bw = ww / n;
          for (let b = 0; b < n; b++) {
            const bh = chip.fx === 'stutter' ? hh * (0.45 + 0.55 * (b / Math.max(1, n - 1))) : hh;
            g.fillRect(x + b * bw, y + (hh - bh), Math.max(1, bw * 0.62), bh);
          }
        } else {
          g.fillStyle = `rgba(236, 240, 242, ${a})`;
          g.fillRect(x, y, ww, hh);
          if (chip.fx === 'throw') {
            g.fillStyle = 'rgba(255, 255, 255, 0.95)';
            const ds = Math.max(2 * dpr, Math.min(ww, hh) * 0.32);
            g.fillRect(x + ww - ds, y, ds, ds);
          }
        }
      }

      // hover highlight
      if (hoverCell.current && hoverCell.current.track < rows && hoverCell.current.sector < cols) {
        const hx = hoverCell.current.sector * cw;
        const hy = (rows - 1 - hoverCell.current.track) * ch;
        g.strokeStyle = 'rgba(255, 255, 255, 0.5)';
        g.lineWidth = Math.max(1, dpr);
        g.strokeRect(hx + 0.5, hy + 0.5, Math.max(1, cw - 1), Math.max(1, ch - 1));
      }

      // keyboard cursor sync
      const cc = view.cursorCell;
      if (cc && cc.plate === p && cc.track < rows && cc.sector < cols) {
        const cx = cc.sector * cw;
        const cy = (rows - 1 - cc.track) * ch;
        g.strokeStyle = '#ffffff';
        g.lineWidth = Math.max(1.5, 1.5 * dpr);
        g.strokeRect(cx + 0.5, cy + 0.5, Math.max(1, cw - 1), Math.max(1, ch - 1));
      }

      // live playhead line(s) centered on cell + spin-direction triangle cue
      const phi = p.angleAt(tv, engine.playing);
      const heads = p.headAngles();
      const headColor = engine.playing ? 'rgba(255, 255, 255, 0.92)' : 'rgba(232, 236, 238, 0.45)';
      g.strokeStyle = headColor;
      g.fillStyle = headColor;
      g.lineWidth = Math.max(1.5, 1.5 * dpr);
      const sweepDir = p.dir > 0 ? -1 : 1; // phi increases -> (h - phi) sweeps left across sectors
      const tri = 4.5 * dpr;
      for (const h of heads) {
        const secPos = mod((h - phi) * cols / TAU + 0.5, cols);
        const px = secPos * cw;
        g.beginPath();
        g.moveTo(px, 0);
        g.lineTo(px, H);
        g.stroke();

        // Directional chevron at top of playhead
        g.beginPath();
        g.moveTo(px, 0);
        g.lineTo(px, tri * 1.4);
        g.lineTo(px + sweepDir * tri, tri * 0.7);
        g.closePath();
        g.fill();
      }
    });

    return () => {
      cancelDrag();
      window.removeEventListener('blur', cancelDrag);
      document.removeEventListener('visibilitychange', onVis);
      stopFrame();
    };
  }, []);

  const cellFromEvent = (e: { clientX: number; clientY: number }) => {
    const cv = cvRef.current;
    if (!cv) return null;
    const rect = cv.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const p = stack.sel;
    const nx = clamp((e.clientX - rect.left) / rect.width, 0, 0.999999);
    const ny = clamp((e.clientY - rect.top) / rect.height, 0, 0.999999);
    const sector = Math.floor(nx * p.steps);
    const track = clamp(p.tracks - 1 - Math.floor(ny * p.tracks), 0, p.tracks - 1);
    return { p, track, sector };
  };

  const paintAt = (p: Plate, track: number, sector: number, d: DragState) => {
    if (track < 0 || track >= p.tracks || sector < 0 || sector >= p.steps) return;
    const visitKey = `${p.index}:${track}:${sector}`;
    if (d.visited.has(visitKey)) return;
    d.visited.add(visitKey);
    const key = track * p.steps + sector;
    const hasChip = p.chips.some((c) => c.key === key);
    if (d.polarity === null) d.polarity = !hasChip;
    if (!d.undoPushed) {
      history.push('chip paint');
      d.undoPushed = true;
    }
    if (hasChip !== d.polarity) {
      p.toggleCell(track, sector);
      notify();
    }
    app.cell.track = track;
    app.cell.sector = sector;
    app.syncCell(false);
  };

  const paintLine = (p: Plate, from: { track: number; sector: number }, to: { track: number; sector: number }, d: DragState) => {
    const ds = to.sector - from.sector;
    const dt = to.track - from.track;
    const steps = Math.max(Math.abs(ds), Math.abs(dt));
    if (steps === 0) {
      paintAt(p, to.track, to.sector, d);
      return;
    }
    for (let i = 1; i <= steps; i++) {
      const sector = Math.round(from.sector + (ds * i) / steps);
      const track = Math.round(from.track + (dt * i) / steps);
      paintAt(p, track, sector, d);
    }
  };

  return (
    <div className="proto-matrix-wrap">
      <div ref={infoRef} className="proto-matrix-info" aria-live="off">
        CLICK/DRAG PAINT · RIGHT-CLICK/ALT FX
      </div>
      <canvas
        ref={cvRef}
        id="proto-matrix"
        className="proto-matrix"
        tabIndex={0}
        role="application"
        aria-label="Unrolled plate matrix. Click or drag to toggle chips, right-click or Alt-click to cycle FX, use arrow keys and Enter to edit, Space to play or stop."
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          const res = cellFromEvent(e);
          if (!res) return;
          e.currentTarget.focus({ preventScroll: true });
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          dragRef.current = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            moved: false,
            polarity: null,
            undoPushed: false,
            visited: new Set(),
            plate: res.p,
            steps: res.p.steps,
            tracks: res.p.tracks,
            downCell: { track: res.track, sector: res.sector },
            lastCell: { track: res.track, sector: res.sector },
          };
        }}
        onPointerMove={(e) => {
          const res = cellFromEvent(e);
          if (res) hoverCell.current = { track: res.track, sector: res.sector };
          const d = dragRef.current;
          if (!d || d.id !== e.pointerId || !res) return;
          // Cancel safely (and release capture) if plate selection or grid dimensions changed mid-drag
          if (res.p !== d.plate || res.p.steps !== d.steps || res.p.tracks !== d.tracks) {
            dragRef.current = null;
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
            } catch { /* ignore */ }
            return;
          }
          if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) {
            d.moved = true;
            paintAt(d.plate, d.downCell.track, d.downCell.sector, d);
          }
          if (d.moved) {
            paintLine(d.plate, d.lastCell, { track: res.track, sector: res.sector }, d);
            d.lastCell = { track: res.track, sector: res.sector };
          }
        }}
        onPointerUp={(e) => {
          const d = dragRef.current;
          if (!d || d.id !== e.pointerId) return;
          dragRef.current = null;
          try {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          } catch { /* ignore */ }
          if (d.moved) return;
          const res = cellFromEvent(e);
          if (!res || res.p !== d.plate || res.p.steps !== d.steps || res.p.tracks !== d.tracks) return;
          const { p, track, sector } = res;
          app.cell.track = track;
          app.cell.sector = sector;
          if (e.altKey) {
            const chip = p.chips.find((c) => c.key === track * p.steps + sector);
            if (chip) {
              history.push('chip fx');
              const fx = p.cycleFx(chip);
              app.announce(`FX ${fx || 'none'}`);
              app.toast(`${p.name} · T${track} S${sector} → ${fx || 'no fx'}`);
              notify();
            }
          } else {
            history.push('chip');
            const added = p.toggleCell(track, sector);
            app.announce(`chip ${added ? 'added' : 'removed'}`);
            app.toast(`${p.name} · chip ${added ? 'added' : 'removed'} at T${track} S${sector}`);
            notify();
          }
          app.syncCell(false);
        }}
        onPointerCancel={() => { dragRef.current = null; }}
        onLostPointerCapture={() => { dragRef.current = null; }}
        onPointerLeave={() => { hoverCell.current = null; }}
        onContextMenu={(e) => {
          e.preventDefault();
          const res = cellFromEvent(e);
          if (!res) return;
          const { p, track, sector } = res;
          const chip = p.chips.find((c) => c.key === track * p.steps + sector);
          if (chip) {
            history.push('chip fx');
            const fx = p.cycleFx(chip);
            app.announce(`FX ${fx || 'none'}`);
            app.toast(`${p.name} · T${track} S${sector} → ${fx || 'no fx'}`);
            notify();
          }
        }}
        onFocus={() => app.syncCell(true)}
        onBlur={() => app.clearCell()}
        onKeyDown={(e) => {
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          if (e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) void app.togglePlay();
            return;
          }
          if (handleCellCursorKey(e)) {
            notify();
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      />
    </div>
  );
}
