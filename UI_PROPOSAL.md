# Orbital Stack — UI Redesign Proposal & Interactive Prototype

## 1. Executive Summary & Design Goals

**Orbital Stack** is a deep, expressive Web Audio micro-rhythm machine: seven rotating concentric plates of sound fragments, real-time polyrhythmic phase motion, per-chip FX (`ratchet`, `stutter`, `reverse`, `throw`), 3D first-person spatial flight (`WASDQEX` + sensor read-head), live microphone sampling/resampling, and deterministic offline 24-bit WAV / stem ZIP export.

The existing interface (`src/ui/*`) exposes every capability cleanly, but packs all controls into a single monolithic 330 px scrollable right sidebar (`#panel`, ~2,200 px scroll height) alongside a verbose multi-line telemetry HUD (`.hud-tr`, `.hud-hint`). That layout forces a false choice between **clutter** (leaving `#panel` open and scrolling constantly between transport, layer sliders, sounds, and export) and **blind performance** (pressing `P` to clear the stage, which hides `PLAY`, `TEMPO`, `NEW PHRASE`, `KEEP 1–4`, and `UNDO/REDO`).

The proposed **"Stage-First Rail + Contextual Inspector"** architecture—implemented and runnable today via `/?ui=proto` (or clicking **`NEW UI ↗`** on `/`)—resolves this trade-off with five design goals:

1. **Stage-First Clarity**: Launch with the 3D orbital stack unobscured (`app.panelHidden === true`), reducing persistent chrome to **30** interactive controls (`16` in `#proto-topbar` + `14` in `#proto-layers`), `0 px` of main-workspace scroll overflow, and `0` persistent prose hint walls.
2. **Zero-Scroll Performance Rail**: Keep transport (`PLAY`, scrubbable `BPM`, phrase/bar readout), phrase generation (`NEW PHRASE`, `STYLE`, `KEEP 1–4`), `UNDO`/`REDO`, `FLY`, stage tool mode, and layer mute/solo/level trim permanently reachable without opening a drawer.
3. **Tabbed Contextual Inspector**: Reorganize the 2,200 px sidebar wall into a sleek 4-tab drawer (`LAYER` / `MIX` / `SOUNDS` / `OUTPUT`) plus a contextual bottom-center `FlightBar` (`#proto-flight`) that mounts only when `flight.on === true`.
4. **Direct-Manipulation Dexterity**: Eliminate mandatory modifier chords (`Shift+click`, `Alt+click`) and 3D overlap occlusion by adding stage pointer tools (`ORBIT` / `EDIT` / `FX` with single-polarity de-flickered drag-paint) and an unrolled 2D Canvas2D `PlateMatrix` (`tracks × steps`, up to `96 × 10 = 960` cells) with live playhead and chip flash.
5. **Zero Audio or Frame-Rate Regression**: Preserve every core singleton (`stack`, `sounds`, `engine`, `flight`, `view`, `history`, `exporter`, `project`), the Web Audio scheduler worker, `view.updateCamera` centering, and the 60 fps `onFrame` DOM/Canvas2D pipeline with **0** React re-renders during idle playback.

---

## 2. Baseline Analysis & Pain Points

### Existing UI Architecture (`src/ui/*`, `src/styles.css`)

- **`src/ui/App.tsx`**: Mounts `<Stage />`, `<Hud />`, `#panel-toggle`, `<FlyDock />`, `<Panel />`, `#drop-veil`, `<Toast />`, and `<LiveRegion />`. Syncs `document.body.classList` flags (`panel-hidden`, `flying`, `dragover`).
- **`src/ui/Stage.tsx`**: Owns `#stage` Canvas2D and `startLoop(cv)` (`src/app/loop.ts`). Supports pointer orbit/look, `Shift+click` cell toggle, `Alt+click` FX cycle, wheel zoom/sensor radius, double-click camera reset, and keyboard cell cursor (`Arrows`, `PageUp`/`PageDown`, `Enter`, `Shift+Enter`, `[ ]`, `- =`, `0`).
- **`src/ui/Hud.tsx`**: Mutates `.hud-stats`, `#pos-readout`, `.hud-tr`, `#flight-readout`, and 7 `<Meters />` rows (`LYR.0`..`LYR.6`, mute/solo button + select meter) directly from `onFrame` via cached DOM text nodes.
- **`src/ui/Panel.tsx` & `src/ui/Sounds.tsx`**: Renders 7 `<section className="block">` sections vertically inside `#panel` (`width: 330px`):
  1. `TRANSPORT` (3 buttons, 5 sliders, 2 spatial buttons, 1 hint paragraph)
  2. `FLIGHT` (4 buttons, 5 sliders, 1 hint paragraph)
  3. `COMPOSE` (`NEW PHRASE`, 7 `Seg` style buttons, `KEEP` + 4 `KeepSlot`s, 4 sliders, 3 action buttons, `FX ON/OFF` + 4 FX toggles, 2 hint paragraphs)
  4. `LAYER` (plate `◀`/`▶`, 6 toggles/buttons, 14 `RHYTHM` sliders, 4 `CUT` buttons, 6 `FRAG` sliders, `CHOKE`, `<FragmentMap />`, `<Pool />` source buttons)
  5. `SOUNDS` (dropzone + `ADD SOUNDS`, `REC MIC`, `RESAMPLE 4s`, `BUILT-INS`, `CLEAR ALL`, `<SoundList />` rows with enable/preview/remove)
  6. `OUTPUT` (`1/2/4 PHRASES`, `AS PLAYED/LOOP`, `EXPORT WAV`, `STEMS .ZIP`, `#export-status`, `SAVE .JSON`, `OPEN .JSON`, `SHARE`, flight note)
  7. `HANDLING` (3 prose paragraphs + `SINGLE-KEY SHORTCUTS` toggle)
- **`src/ui/controls.tsx` & `src/ui/keys.ts`**: Provides `Slider` (log/index mapping, `onStart` undo grouping, double-click reset, `aria-valuetext`), `Seg`, `Toggle`, `usePressable` (450 ms tap vs. hold), and global physical `e.code` shortcuts.

### Concrete Pain Points

1. **2,200 px Monolithic Sidebar Wall**: `#panel` stacks **34 range sliders**, **~85+ fixed buttons/toggles**, and **~30+ dynamic sound/pool buttons** into a single scrolling column (~2,200 px tall). Moving between `TEMPO`/`NEW PHRASE`/`KEEP` (top), `LAYER` sliders (middle, ~1,100 px down), `SOUNDS`, and `OUTPUT` (bottom) requires continuous vertical scrolling.
2. **The Clean-Stage Paradox**: Pressing `P` (`panel-hidden`) frees the 3D viewport, **but removes `PLAY`, `BPM`, `NEW PHRASE`, `KEEP 1–4`, `UNDO/REDO`, and every layer control**, forcing mouse/touch users to reopen the 330 px wall or memorize 15+ single-key shortcuts.
3. **Persistent Telemetry & Prose Noise**: `.hud-tr` permanently prints 6–12 lines of uppercase monospace stats (`TARGET LOCK`, `X`, `θ`, `ω`, `CYC`, `STEPS`, `CHIPS`, `CUT`, `STYLE`, `TRIG`), `.hud-hint` adds a bottom banner, `HANDLING` adds 3 prose paragraphs, and 6 `.hint` paragraphs occupy vertical space inside `#panel`.
4. **Control Duplication**: Flight toggle (`✈ FLY`) appears in both `#fly-dock` and `#flight-block`; `MUTE`/`SOLO` appear in both `.hud-bl` meters and `#layer-block`; position/phrase telemetry appears in `.hud-stats`, `#pos-readout`, and the canvas frame ring.
5. **Modifier-Chord & 3D Overlap Friction**: Editing chips directly on `#stage` requires `Shift+click` to add/remove and `Alt+click` to cycle FX—slow for rapid multi-cell sculpting and inaccessible to touch/trackpad users. At low `SPACING` (`30%`) or high rotation speed, foreground discs visually overlap inner plates (`LYR.1`, `LYR.2`), making 3D cell picking unreliable without a 2D plate view.
6. **Flat 20-Slider Layer Dump**: All 14 `RHYTHM` and 6 `FRAGMENTS` sliders sit in a single ungrouped vertical stack, inflating scroll depth when adjusting related parameters.

---

## 3. Proposed UI Architecture ("Stage-First Rail + Contextual Inspector")

The prototype lives in `src/proto/` (`protoState.ts`, `ProtoApp.tsx`, `TopBar.tsx`, `HoverPill.tsx`, `Overlays.tsx`, `ProtoStage.tsx`, `LayerStrip.tsx`, `Inspector.tsx`, `PlateMatrix.tsx`, `FlightBar.tsx`, `proto.css`) — lazy-loaded via `React.lazy` from `src/main.tsx` so Classic `/` pays zero bundle cost — and shares controls, definitions, and stage input helpers with Classic via `src/ui/shared.tsx`.

### 3.1 Top Performance Bar (`#proto-topbar`)
Always visible at the top of the viewport (`flex-wrap: wrap`, `overflow: visible` so badges and popovers never clip), containing **16 persistent interactive controls** plus the non-interactive brand badge and live `#proto-pos` phrase/bar readout (`onFrame`):

- **Transport & Tempo**: `▶ PLAY / ■ STOP` (`#btn-play`), scrubbable `#proto-bpm` spinbutton (`role="spinbutton"`, `40–200 BPM`: drag horizontally/vertically to scrub, click to type numerically, double-click to reset `112 BPM`, `ArrowUp/Down/Left/Right` ±1 or `Shift` ±5), and live `#proto-pos` (`01.1/08 · P01`).
- **Phrase & Scene Performance**: `NEW PHRASE` (`#btn-new-phrase`: tap = now, `Shift+click` or 450 ms hold = queue at next phrase line), `#proto-style-btn` (opens `#proto-style-menu` 7-style popover on demand), `KEEP` (`#btn-keep`), 4 `KeepSlot` pills (`#proto-keep-row`, where populated slots mount an unclipped `×` release button and accept `Delete`/`Backspace` on focus), and `↶` / `↷` (`#btn-undo` / `#btn-redo`).
- **Mode, Tool & Utility**: `✈ FLY / LAND` (`#dock-fly`), `#proto-tool-btn` (cycles `ORBIT` → `EDIT` → `FX`), `INSPECTOR` (`#panel-toggle`, unified with `!app.panelHidden`), `⌘K` (`#proto-palette-btn`), and `CLASSIC ↩` (`#proto-classic-switch`).

### 3.2 Interactive Layer Strip (`#proto-layers`)
Replaces passive `.hud-bl` meters at bottom-left with **14 persistent interactive controls** (`7` mute/shift-solo `.mbtn` buttons + `7` `.proto-plate-pill` plate pills):

- **60 fps Zero-Re-Render Meters**: Each plate pill displays `LYR.0`..`LYR.6`, compact `H` (hold) / `S` (solo) status badges, and a live meter bar, peak hold indicator, and numeric level updated directly via DOM refs in `onFrame`.
- **Disambiguated Gestures**:
  - **Single click (`<= 4 px` movement)**: Selects the plate (`app.select(i)`).
  - **Re-click on already-selected plate**: Opens the Inspector directly to the `LAYER` tab (`protoActions.setTab('layer'); app.setPanelHidden(false)`).
  - **Pointer drag (`> 4 px` movement)**: Scrubs `plate.level` (`0..1.2`), calling `app.startLayerGesture('level')` once at drag start for 1-step undo grouping.
- **Collision-Free Responsive Behavior**: Hides automatically at `<= 1100 px` when `flight.on === true` (yielding to `FlightBar`) and at `<= 760 px` when the mobile bottom-sheet Inspector is open.

### 3.3 Contextual 4-Tab Inspector (`#panel`)
Unified directly with `app.panelHidden` (`P`, `I`, `#panel-toggle`, or re-clicking a selected plate pill) so `body.panel-hidden`, `app.panelEl`, and `view.updateCamera` centering work without modifying `src/core/view.ts`. Renders as a `360 px` right glass drawer on desktop (`> 760 px`) and a `48vh`/`48dvh` bottom sheet on narrow viewports (`<= 760 px`), with 4 tabs (`role="tablist"`):

1. **`LAYER`**: Plate switcher (`◀ #sel-name ▶`), quick toggles (`HOLD`, `MUTE`, `SOLO`, `DIR`, `REGEN`, `DRAW`), and a 3-way sub-view switch (`CONTROLS` | `MATRIX` | `MAP`):
   - `CONTROLS`: Compact 2-column grid of `<Slider key={p.index} ... />` for all 14 `RHYTHM` parameters, `CUT` 4-way `Seg`, all 6 `FRAGMENTS` parameters, `CHOKE`, and `SAMPLES FROM` `<Pool />`.
   - `MATRIX`: Interactive Canvas2D `<PlateMatrix />` (`tracks × steps`, supporting up to `96 × 10 = 960` cells) with `onFrame` live read-head cursor(s) and chip-fire flash, click/single-polarity drag-paint, right-click/`Alt+click` FX cycling, and bidirectional `view.cursorCell` keyboard cursor sync.
   - `MAP`: Reused `<FragmentMap />` live waveform/fragment display + `<Pool />`.
2. **`MIX`**: Global mix & phrase (`MASTER`, `SPACE`, `THROW WET`, `EVOLVE`, `PHRASE`, `BREAKS`, `BEAT·ALL`), `REGEN ALL` / `MUTATE ALL`, `CHIP FX` (`FX ON/OFF` + 4 types), View & Spatial (`SPACING`, `ORBIT/SPLIT`, `AUTO-ORBIT`, `EAR`, `PAN`), and `SINGLE-KEY SHORTCUTS`.
3. **`SOUNDS`**: File dropzone + `ADD SOUNDS`, `REC MIC`, `RESAMPLE 4s`, `BUILT-INS`, `CLEAR ALL`, and reused `<SoundList />`.
4. **`OUTPUT`**: `1/2/4 PHRASES`, `AS PLAYED` / `LOOP`, `EXPORT WAV`, `STEMS .ZIP`, `#export-status`, `SAVE .JSON`, `OPEN .JSON`, `SHARE`, and `#export-flight-note`.

### 3.4 Contextual Flight Bar (`#proto-flight`), Hover Pill (`#proto-hover`), & Dialogs (`⌘K` / `?`)
- **`FlightBar` (`#proto-flight`)**: Mounted at bottom-center **only** while `flight.on === true`. Exposes `✈ LAND` (`#btn-fly`), `AUTOPILOT`/`MANUAL` (`#dock-auto`), `PASS: ALL/CHANCE`, `↺ RESTART`, touch/mouse hold buttons (`▲ THRUST`, `▼ REV`, `■ BRAKE`), `onFrame`-updated `NEAR`/`FLAM` readout (`#proto-flight-readout`), and all 5 inline flight sliders (`SENSOR`, `SENSOR LVL`, `HEADS MIX`, log-scale `PROXIMITY`, `SPEED`).
- **`HoverPill` (`#proto-hover`)**: Single compact top-right line positioned dynamically below `#proto-topbar` (`--proto-topbar-bottom`) that stays `hidden` when idle and surfaces via `onFrame` for full chip hover details (`RATE`, `P%`, `ACCENT`/`BEAT`, `×fxN`), queued phrase/scene switches (prioritized above cell cursor), and keyboard cell cursor without duplicating `FlightBar` telemetry.
- **`CommandPalette` (`⌘K` / `/`) & `ShortcutsModal` (`?`)**: Accessible modal dialogs (`role="dialog"`, `aria-modal="true"`, Tab focus trap, combobox/listbox ARIA with `aria-activedescendant`, initial focus & focus restoration) replacing the inline `HANDLING` prose wall and `.hud-hint` banner. Single-key `/` and `?` honor `app.shortcuts` (WCAG 2.1.4) while chorded `⌘K` stays always active.

---

## 4. Before / After Workflow & Clutter Comparisons

Measured at `1280×800` desktop launch (`app.panelHidden = false` in Classic vs. `app.panelHidden = true` in Prototype):

| Metric / Workflow | Classic Baseline (`/`) | Orbital Prototype (`/?ui=proto`) | Improvement |
| --- | --- | --- | --- |
| **Persistent visible interactive controls on launch (`1280×800`)** | **> 65** visible (`~48+` in initial viewport + `~120` in `#panel` DOM) | **30** (`16` in `#proto-topbar` + `14` in `#proto-layers`) | **≥ 54% fewer** persistent controls |
| **Main workspace vertical scroll overflow** | `#panel` ~2,200 px scroll column | **0 px** (workspace uncluttered; Inspector is tabbed) | **0 px** workspace scroll |
| **Persistent telemetry & prose walls on screen** | 6–12 lines `.hud-tr` + `.hud-hint` + 6 `.hint` + 3 `HANDLING` ¶ | **0** lines when idle (`#proto-hover` hidden; `?` on demand) | **100% prose/wall removal** |
| **Performance Loop** (`Play → Change Tempo → New Phrase → Keep Slot 1`) | Open/scroll `#panel` top if lower section active; 4+ actions + scroll | **0 scroll actions**, **4 direct actions** in `#proto-topbar` | Always reachable even with stage clear |
| **Edit Hidden/Tight Plate Cells** (`LYR.2` at `SPACING = 30%`) | `Shift+click` per cell (occluded by front discs) or keyboard cursor | **Stage `EDIT` tool**: 1 tool click + 1 click/drag per cell; or **`MATRIX`**: 3 clicks (`LYR.2` → re-click → `MATRIX`) + 1 click/drag per cell | **0 modifier chords**, **0 occlusion** |
| **Flight + Tuning** (`Enter Flight → Adjust SENSOR & PROXIMITY`) | `F` / `#dock-fly`, then open/scroll `#panel` to `#flight-block` | **1 click (`F` / `✈ FLY`)** mounts `#proto-flight` with inline sliders | **0 sidebar opens or scrolls** |
| **Add/Preview Sound + Export LOOP WAV** | Scroll ~1,400 px down to `SOUNDS`, then ~450 px to `OUTPUT` | `INSPECTOR` → `SOUNDS` tab → `OUTPUT` tab (pinned tab bar) | **Direct 1-click tab switch** |

---

## 5. Maintaining & Enhancing Control and Dexterity

### 5.1 100% Capability Parity Matrix

Every capability in `src/ui/` remains directly accessible in `ProtoApp`:

| Baseline Section | Capabilities Preserved in Prototype |
| --- | --- |
| **Transport & View** | `Play/Stop`, `BPM` (`40–200`), `Master`, `Space`, `Spacing`, `Evolve`, `Orbit/Split`, `Auto-Orbit`, `Ear`, `Pan` |
| **Flight** | `Fly/Land`, `Autopilot/Manual`, `Pass All/Chance`, `Restart Path`, `Sensor`, `Sensor Lvl`, `Heads Mix`, `Proximity` (log scale), `Speed`, hold `Thrust`/`Rev`/`Brake`, `WASDQEX`/`Shift`/`C`/`Esc` |
| **Compose** | `New Phrase` (immediate & quantized hold/`⇧N`), 7 `Style`s, `Keep` + 4 `Slots` (next-bar / next-phrase / `×` & `Delete`), `Phrase` bars, `Breaks`, `Beat·All` (mixed state), `Throw Wet`, `Undo`/`Redo`, `Regen All`, `Mutate All`, `FX On/Off` + 4 FX types |
| **Layer** | Plate `◀`/`▶`/keys `1–7`/strip click, `Hold`, `Mute`, `Solo`, `Dir`, `Regen`, `Draw`, all 14 `Rhythm` sliders, `Cut` (`overlap`/`divide`/`transient`/`random`) + all 6 `Fragments` sliders + `Choke`, `FragmentMap`, `Samples From` pool, stage & `PlateMatrix` chip/FX editing |
| **Sounds** | `Add Sounds` (file picker + global `useFileDrop`), `Rec Mic`, `Resample 4s`, `Built-ins`, `Clear All`, per-sound enable/preview/remove |
| **Output & Handling** | `1/2/4 Phrases`, `As Played / Loop`, `Export WAV`, `Stems .ZIP`, `Save .JSON`, `Open .JSON`, `Share`, `Single-Key Shortcuts` toggle |

### 5.2 Direct-Manipulation & Keyboard Dexterity Enhancements

- **Stage Tool Modes (`ORBIT` / `EDIT` / `FX`) in `ProtoStage.tsx`**:
  - `ORBIT` retains exact Classic semantics (`Shift+click` toggle, `Alt+click` FX cycle, drag orbits).
  - `EDIT` enables 1-click chip toggling, **single-polarity de-flickered drag-paint** (recording `!cellHasChip` on first cell hit, pushing **1** `history.push('chip paint')` step per stroke, and tracking visited `${plate.index}:${track}:${sector}` keys in a per-drag `Set` so dragging across spinning plates never flickers at 60 Hz), plus right-click (`contextmenu`) FX cycling.
  - `FX` enables 1-click FX cycling.
  - Middle-mouse drag, `Shift`+drag, `Alt`+drag, or dragging empty background (`!hit?.inAnnulus`) seamlessly falls back to camera orbit in any tool mode (keeping `Space` dedicated to Play/Stop without conflict); double-click camera reset is gated to `ORBIT` mode; when `flight.on === true`, pointer drag **always** steers `flight.look()`.
- **Unrolled 2D `PlateMatrix` (`PlateMatrix.tsx`)**: Renders `tracks × steps` (up to `96 × 10 = 960` cells) in Canvas2D with an offscreen cached static grid/beat/downbeat backdrop, identity-cached chip map, cell-centered playhead(s) with spin-direction cue, chip fire flash, interpolated single-polarity drag-paint, right-click/`Alt+click` FX cycling, `Space` Play/Stop parity, and full arrow/Enter keyboard navigation synced to `view.cursorCell`.
- **Capture-Phase Shortcut Arbitration (`ProtoApp.tsx`)**: A window `keydown` listener in `{ capture: true }` sits above `src/ui/keys.ts` so `⌘K` / `/` (Command Palette), `?` (Shortcuts), `I` (Inspector), and `Escape` (closing open overlays before landing flight) behave deterministically without text-input leakage.

---

## 6. Performance & Architecture Invariants

1. **Zero React Re-Renders During 60 fps Playback**: `startLoop` (`src/app/loop.ts`) and `onFrame` (`src/app/store.ts`) drive `#stage`, `#proto-pos`, `#proto-layers` meter bars/peaks, `#proto-hover`, `#proto-flight-readout`, `PlateMatrix`, and `FragmentMap` strictly via cached DOM refs and Canvas2D draws. `ProtoApp` increments `window.MR_DEBUG.protoRenders` in its render body—remaining completely constant over idle 60 fps playback.
2. **Audio & Core Isolation**: Switching between Classic `/` and Prototype `?ui=proto` via `#ui-proto-switch` / `#proto-classic-switch` uses `window.history.replaceState` (preserving `#mr2.` share hashes and live Web Audio / `stack` / `engine` / `flight` singletons) without touching `src/core/*` or `src/app/*`.
3. **Viewport Centering & Accessibility**: `Inspector` reuses `#panel` and `app.panelEl`, so `view.updateCamera` centers the 3D stack automatically at desktop (`1280×800`), landscape (`740×400`), and portrait (`390×844`) viewports. Interactive targets enforce `>= 24 px` (`>= 44 px` on `@media (pointer: coarse)`), toggles expose `aria-pressed`, sliders expose `aria-valuetext`, dialogs implement `role="dialog"` + `aria-modal="true"` with focus capture/restoration, and `#drop-veil`, `#toast`, and `#sr-live` remain intact.

---

## 7. Concrete Launch & Verification Instructions

### Install & Run Locally

```bash
npm install
npm run dev
```

- **Prototype Direct URL**: Open `http://localhost:5173/?ui=proto` (or `http://localhost:5173/?proto=1`).
- **Live Switch from Classic**: Open `http://localhost:5173/` and click **`NEW UI ↗`** (`#ui-proto-switch`) in the bottom-right corner; return anytime via **`CLASSIC ↩`** (`#proto-classic-switch`).

### Build & Preview Production Bundle

```bash
npm run build
npm run preview
```

### Verification Commands

```bash
# 1. TypeScript strict typecheck
npm run typecheck

# 2. Node unit & state tests (121 tests, including tests/proto-state.test.mjs)
npm test

# 3. Existing fast Web Audio Playwright suite (classic / regression check)
npm run test:audio

# 4. Prototype Playwright showcase & performance/dexterity suite
npx playwright test tests/browser/proto-showcase.spec.mjs
```
