# Performance Budgets — Decorative 3D Objects

Dog Dash uses a lightweight **Decoration Budget** registry so new flowers, creatures, ribbons, and background layers cannot silently blow past frame-rate guardrails.

## Quick start (two lines)

```ts
import { decorationBudget } from './decoration_budget';

decorationBudget.register('my_prop', {
    label: 'My glowing prop',
    category: 'foliage',      // foliage | creatures | effects | background3d
    maxActive: 24
});

// Before spawning:
if (!decorationBudget.canSpawn('my_prop')) return;
if (!decorationBudget.reportSpawn('my_prop')) return;

// When despawning / streaming cleanup:
decorationBudget.reportDestroy('my_prop');
```

For fixed **InstancedMesh** pools (allocated once at boot), call `syncCount(id, instanceCount)` after construction instead of per-spawn `reportSpawn`.

## Categories

| Category | Examples | Typical cap style |
|----------|----------|-------------------|
| `foliage` | Ferns, roses, scattered trees | Derived from `LEVEL_CONFIG.foliageDensity` |
| `creatures` | Butterflies, koi schools, space friends | Small active sets (≤20–100) |
| `effects` | Crystal chimes, wind mobiles, particles | Per-slice streaming, hard max |
| `background3d` | Nebula puffs, ribbon veils, parallax asteroids | Instanced or merged; fixed pools |

## Level config drives budgets

`applyLevelDecorationBudgets(cfg, objectDensityMultiplier)` (called on level start and when FPS scaler changes) updates:

- **`foliage_scatter`** — `sum(foliageDensity) × viewportWidth/100 × multiplier`
- **`crystal_chimes`** — from `chimeDensity`
- **`wind_chimes`** — from `windChimeDensity`
- **`vacuum_kelp` / `ice_needle_cluster` / `magma_heart`** — from matching `foliageDensity` keys (capped at 6)

Add new density fields in `level_config.ts`, then wire them in `applyLevelDecorationBudgets`.

## Debug overlay

- **Dev builds** or **`?debug`** in the URL: press **\`** to open the debug panel.
- Scroll to **Decoration Budgets** — live `current/max` per category (green → yellow at cap → red if over).

Production builds keep counter enforcement with **no DOM overlay** unless `?debug` is present.

## Enforcement path

Registering with `decoration_budget.ts` is still opt-in — nothing forces a
new system to call `register`/`syncCount`/`reportSpawn`. Three layers exist
today (or are landing) to catch a system that skips it, at different points
in the workflow:

1. **Debug-panel drift auditor** (dev-time, manual) — `src/decoration_budget_auditor.ts`
   walks the live scene graph (`scene.traverse()`, summing `InstancedMesh.count`
   + 1 per plain `Mesh`) and compares that total against the sum of
   `decorationBudget.getSnapshot()`'s `currentActive` values. It cannot
   attribute a specific mesh to a specific system (that would need invasive
   per-object tagging across ~70 env systems and everything else in the
   scene), so instead it tracks that gap *relative to a baseline* captured the
   first time it samples the scene, and flags when the gap grows meaningfully
   beyond that baseline — i.e. something new is adding scene nodes without a
   matching registry update. It renders as its own section in the debug panel
   (`` ` `` in dev or `?debug`), next to the Decoration Budgets section it
   cross-checks. This is a manual, dev-time signal — nobody is forced to look
   at it.
2. **CI unit coverage** — `tests/unit/decoration_budget_coverage.test.ts`
   constructs each of a set of env systems directly against a bare
   `THREE.Scene` (no renderer, no DOM, bypassing the whole game bootstrap) and
   asserts their `decorationBudget` counts are present and within their
   declared `maxActive`. This catches a *regression* in an already-covered
   system's registration (e.g. someone changes a spawn path and forgets to
   update the `syncCount` call), but does not by itself catch a *new* system
   that never gets added to this test file — that's a human review step, same
   as remembering to register at all.
3. **`defineEnvSystem`'s `budget` field** (`src/level_manager/define_env_system.ts`,
   `src/level_manager/env_manifest.ts`) — required
   `{ category: DecorationCategory; instances: number }` on every live
   manifest entry. `level_env_registry.ts` loads deferred env systems from
   this table. Install registers `env:<flag>` with `decorationBudget.register`,
   and activate/deactivate `syncCount` to the declared instances / 0.
   A new `LevelEnvironments` flag without `budget` + descriptor metadata
   fails `tsc` and `npm run check:env-registry`. This still cannot catch a
   system that never gets a manifest entry; that is the closed-loop checker.

The auditor (1) is still a visual net, (2) still only covers systems in that
test file, and (3) is now the compile-time + install-time gate for deferred
env flags.

## Authoring rules

1. **Prefer `InstancedMesh`** for anything that repeats (flowers in a field, bubbles, nebula puffs, butterfly swarms).
2. **Hero objects (1–3)** can be heavier — merged meshes, unique materials, interaction logic (e.g. toy rockets, moon snail).
3. **Background scrollers** must be instanced or merged — no per-chunk `new Mesh()` loops for dozens of copies.
4. **Share materials** — use `candy_materials.ts` `cacheKey` / `trackMaterial`, or `markShared()` from `gpu_resources.ts`; aim for &lt;5 material variants per system.
5. **Measure before/after** — toggle the debug panel FPS readout and enable **Wireframe** to see draw-call pressure.
6. **Register early** — add your budget in `registerDefaultDecorationBudgets()` so the overlay and caps are visible from boot.
7. **Pair spawn/destroy** — every `reportSpawn` path must `reportDestroy` on all exit paths (stream cull, deactivate, clear, expire).

## Dispose / GPU lifetime

Streaming systems create and destroy many meshes. Incomplete teardown leaks WebGL/WebGPU memory across long runs and restarts.

### Owned vs shared

| Kind | How marked | On mesh teardown (`disposeObject`) |
|------|------------|--------------------------------------|
| **Owned** | Created for one mesh/system; unmarked | Dispose geometry, material(s), and owned texture maps |
| **Shared / cached** | `markShared(resource)` or candy `cacheKey` via `retainMaterial` | **No-op** — leave alive for other users |
| **Owned clone** | `.clone()` of a shared prototype (e.g. toy rocket hull) | Dispose the clone only |

Rules:

1. Call `disposeObject(obj)` after `scene.remove` on streaming/recycle paths (foliage, geological, obstacles, candy belt, slingables).
2. Never `material.dispose()` on `foliageMaterials`, candy `cacheKey` mats, module singletons, or `SHARED_*_GEOMETRY` — mark them shared at creation instead.
3. `disposeCandyMaterial` / `disposeMaterialIfOwned` are safe for mixed trees; they no-op on shared mats.
4. `disposeCandyMaterialCache()` is **app-teardown only** (process-lifetime cache).
5. Level start calls `decorationBudget.resetCounts()` then re-syncs live foliage / void roots / butterfly / nebula fixed pools.

### Debug leak detector

In **dev** or **`?debug`**: open the debug panel (`` ` ``) → **GPU Resources**.

- Live approximate geometry/material create−dispose counters
- **Force stream cleanup** — runs foliage + geological + obstacle behind-camera culls, then samples counts for ~60 frames

Expect owned counts to drop after forced cleanup and stabilize (shared mats/geos remain).

### Memory plateau (WebGPU)

The old "±80 MB of the post-first-run value" figure was a manual WebGL spot-check from before the
renderer moved to WebGPU. It is retired: **do not assume any fixed band**. Derive it per device:

1. **Warm-up cycle.** Fly chapters 1 to 6 once. The range of each metric at the end of every chapter
   is that device's band (heap, `dogDashDiag().gpu.*`, scene objects, decoration occupancy).
2. **Later cycles.** Fly the journey again. Every later cycle must stay inside the warm-up band plus
   a tolerance (`max(absolute, 5% of the band maximum)`), and the end-of-cycle value must not rise
   for `soak.maxMonotonicRunCycles` cycles in a row ([`tests/soak/plateau.ts`](../tests/soak/plateau.ts),
   thresholds in [`.github/perf-budget.json`](../.github/perf-budget.json) `soak`).
3. **Where the numbers come from.**
   - `npm run soak` — the real simulation (composition root, `stepSimulation`, WASM) headless, three
     cycles, post-GC heap, WASM linear memory, scene geometries/materials/objects and decoration
     occupancy per chapter. **No GPU**: it proves the JS-side streaming and cleanup plateau, not
     texture/buffer memory.
   - `window.dogDashDiag()` — on-demand snapshot in any build (GPU live counts, `renderer.info`
     geometries/textures, draw calls, decoration budgets vs caps, scene size, pixel ratio).
   - `npm run perf:capture` — drives a real browser against a URL and records `performance.memory`
     plus `dogDashDiag()` samples across a gameplay window. Chrome Task Manager's *GPU Process*
     column is the only way to see GPU memory itself; record it by hand next to the trace.

**Restart cannot retain memory.** `restartRun()` is `location.reload()` (pause menu, game over,
finish screen, hub), so a "restart cycle" starts from a fresh heap and a fresh GPU device. The soak
therefore runs **each cycle in its own process**, which is what a restart is. (An earlier version
re-entered `startRun()` inside one process; that is not a path a player can take, and it produced
"growth" that was the harness's, so it was discarded.) Growth that matters is chapter-to-chapter
within one page load, and the soak prints that per chapter.

**What the soak found (and what fixed it).** A cycle ends at the journey's end (x = 5200), as the
finish check does in the product. Measured on this container, headless, no GPU, 3 cycles:

| Metric (peak per cycle) | Before | After |
|---|---:|---:|
| JS heap, post-GC | 140 / 137 / 138 MB | 98 / 95 / 95 MB |
| Scene objects | 15,248 / 14,595 / 14,718 | 7,795 / 7,147 / 7,296 |
| Scene geometries | 8,151 / 7,945 / 7,999 | 4,854 / 4,509 / 4,612 |
| WASM linear memory | 8 / 4 / 8 to 16 MB | 1 / 1 / 1 MB |
| `PointLight`s in the scene at the finish | 784 | 50 |
| Journey simulation time | 150 s | 100 s |

Two real leaks, both invisible to a short play-test and both present before this release:

1. **`CollectibleOrb`s were never removed** (`OrbManager.cleanupOrbsBehind` existed and was never
   called; collected orbs were only hidden). Orbs spawn about once a second and each carries a point
   light plus several meshes, so a full journey left ~690 live point lights and thousands of meshes in
   the scene, and `orbManager.update`, the spatial fill and collection scanned all of them every sim
   step. Fixed with `OrbManager.cullStale`, called before the spatial fill.
2. **Tunnel sections were never released** (`IndustrialGeometryManager`: industrial and whale-rib
   chapters stream sections ahead of the camera, each with its own geometries/materials, and nothing
   removed them). Fixed with `IndustrialGeometryManager.cullBehind`.

After both, scene objects still rise from ~5.5k (chapter 1) to ~7.5k (chapter 6) in a run, which is
the later chapters having more content, not accumulation: a run started directly at chapter 6 has
about 8k objects. Treat that gradient as the baseline to beat, not as proof of zero retention.

**What the soak cannot say.** It has no GPU: texture/buffer memory on a real adapter is not measured,
and the headless run does not render, so retained *GPU* resources are inferred from unique
geometries/materials reachable from the scene. The WebGPU memory band for a device must still come
from `perf:capture` + Chrome Task Manager on that device. Decoration caps are judged only after a
chapter has settled (3600 steps): when a chapter lowers a cap, instances from the previous chapter are
obstacles that drain as the rocket flies past them (`void_root_ball` took about 2000 steps, always
drained). Cycle ends differ by a few percent from the seed alone, so the monotonic-rise rule has a
2 % relative floor for counts.

- `src/candy_materials.ts` — `trackMaterial` / `cacheKey` / `estimateCandyMaterialCost` / `disposeCandyMaterial`

## JavaScript bundle budgets (production)

Enforced by [`scripts/check-bundle-budget.mjs`](../scripts/check-bundle-budget.mjs) (`npm run check:budget`,
run by `release:validate` and therefore CI) against [`.github/perf-budget.json`](../.github/perf-budget.json).
Sizes are gzip kB as `vite build` prints them (zlib default level, rounded half-up from exact bytes).
"Initial load" is the entry script plus every chunk it reaches through **static** imports, which is what
a cold title screen must download. Lazy chunks reached through `import()` are not counted.

| Budget | Ceiling | Measured (Release 4) | Before (`f546e69`) |
|--------|--------:|---------------------:|-------------------:|
| Entry chunk gzip | 215.0 | 214.96 | 176.57 |
| `three` vendor gzip | 331.7 | 331.70 | 331.70 |
| **Initial JS total gzip** | **563.5** | **563.14** | **599.07** |
| Initial JS requests | 3 | 3 | 7 |
| Largest initial chunk raw | 1190 kB | 1188.06 | 1188.06 |
| `optimized-*.wasm` raw | 13 kB | 12.03 | 12.03 |
| `rocket-*.glb` raw | 702 kB | 701.04 | 701.04 |

**Reviewed exception: entry gzip.** The issue's no-regression ceiling for the entry was 176.47 kB;
`f546e69` was already at 176.57. The entry is now 214.96 kB because four chunks that the old
`manualChunks` rules wrongly made eager were folded into it (below). The metric that tracks what a
player downloads, **initial JS total, fell 35.9 kB gzip (-6.0%) and the initial request count fell
from 7 to 3** even after adding the hardening code in this release (about 4 kB gzip of notices,
fault reporting, build identity, lifecycle and persistence recovery). The exception needs a
maintainer's explicit approval in review; it is not self-granting. Lower a ceiling whenever you
shrink something; raise one only with the same kind of written exception.

### Why the old `manualChunks` rules were removed

The previous config assigned `hub_screen`, `journey_map`, `victory_system` and `tutorial_system` to
named chunks "so they load lazily". Rollup also pulls every module that is *only reachable from a
manual chunk's modules* into that chunk, so shared code (`game_runtime`, `wasm_loader`,
`spatial_index`, `webgpu_probe`, `space_friends`, `dog_cockpit`, `collectibles`, ...) landed in
`meta-ui` and `tutorial`, the entry imported those chunks statically, and a cold visit
`modulepreload`ed all six (`three`, `journey-map`, `meta-ui`, `tutorial`, `victory`, `audio`).
Checked with a module-graph trace: the lazy groups themselves were **not** statically reachable from
the entry; the chunk rules were what made them eager. With only `three` and `audio` pinned, Rollup
splits on the real `import()` boundaries and `hub_integration`, `journey_map`, `victory_system` and
`tutorial_system` are separate chunks fetched when first used.

Do **not** add a `manualChunks` rule for lazy UI again. `check:budget` fails if a chunk matching
`forbiddenInInitialLoad` shows up in the initial load.

### Cold-load chunks (title screen)

| Chunk | Role | Size (minified) | Notes |
|-------|------|-----------------|-------|
| `index-*.js` | Boot, HUD shell, game loop, level manager, shared gameplay code | 742 kB raw / 214.96 kB gzip | Over the original 176.47 kB ceiling by a reviewed exception (above) |
| `three-*.js` | Three.js + WebGPU/TSL | 1,188 kB raw / 331.70 kB gzip | Cached vendor; pinned by `manualChunks` |
| `audio-*.js` | Procedural audio | 76 kB raw / 16.5 kB gzip | Statically imported by the game systems, so eager |

Title network is exactly those three scripts, plus `optimized-<hash>.wasm` (12 kB) on the
critical path and `rocket-<hash>.glb` (701 kB) fetched without blocking the title.

### Lazy chunks (dynamic import)

| Chunk | Modules | When loaded |
|-------|---------|-------------|
| `hub_integration` / `hub_screen` | Space Base hub, crafting, bestiary UI | Hub open / bestiary key (`meta_ui_loader`) |
| `journey_map` | Journey map overlay | Map open |
| `victory_system` | Victory celebration | First gameplay click (`ensureGameplayReady`) |
| `tutorial_system` | Tutorial UI | Same gate |
| `game_managers_impl`, `clouds`, level systems | Friends / flora / candy / clouds, per-level décor | Same gate / per-level |
| `diagnostics` | `window.dogDashDiag()` collector | When called |

### Assets: content-hashed, never fetched by a fixed name

`optimized.wasm` and `rocket.glb` used to be requested as `./build/optimized.wasm` and `rocket.glb`.
The host caches `.wasm`/`.glb` for two days, so after an in-place deploy a returning browser could
pair a new `index.html` with an old binary, or the reverse. Both are now referenced with
`new URL(..., import.meta.url)` and emitted as `assets/optimized-<hash>.wasm` / `assets/rocket-<hash>.glb`.
`vite.config.ts` removes the unversioned copy that `publicDir` also writes and moves the source map
next to the hashed binary (where the `.wasm`'s `sourceMappingURL` points); `check:budget` and
`verify:deploy` fail on an unversioned copy. `rocket.glb` moved from `public/` to `src/assets/`, and the
two unreferenced 162 kB images (`rocket.jpg`, `concept.jpg`) moved to `docs/media/` so they no longer ship.

### Not done, with the reason

- **`rocket.glb` textures.** Two embedded 2048x2048 JPEGs are 389 kB of the 701 kB model; at ~2 world
  units tall that is far more than the rocket needs. Re-encoding changes approved visuals, and this
  work had no WebGPU hardware to re-run the visual spot-check, so it is left as a measured candidate.
- **Entry code that only gameplay needs** (`pickup_art/powerup_rigs` 35 kB, `hazard_art`, `hud_system`,
  ...) could move behind `ensureGameplayReady`. That is a refactor of code the replay fixtures pin;
  it needs its own change and a replay re-record check, not a blind chunk rule.
- **`dream_portal_update.ts` warning** (static from `loop_world`/`startup`, dynamic from
  `env_manifest`): the module is on the per-frame path, so it belongs in the entry whatever the
  dynamic import says. Making it lazy saves nothing; the warning stays visible rather than being
  silenced or the limit raised.

### Per-level async chunks

[`ensureLevelSystemsForLevel(n)`](../src/level_systems_loader.ts) reads `LEVEL_CONFIG[n]` and loads only missing systems **before** `startLevel`. Prefetch runs at ~75% of the current segment (`maybePrefetchNextLevel`). Boot uses stubs from [`deferred_system_stubs.ts`](../src/deferred_system_stubs.ts) until install.

| Level | Example async modules |
|-------|------------------------|
| 1 Neon Garden | pastel nebula, liquid metal, asteroid field, god rays, lightning, crystal chimes, candy field, magic paintbrush (+ managers / clouds via `ensureGameplayReady`) |
| 2 Asteroid Belt | `ghost_debris`, `black_hole`, `chroma_shift`, `storm_geodes`, `slingable_objects`, `dream_portal`, grav lens |
| 3 Orbital Descent | `meteor_shower`, `planetary_horizon`, `reentry`, `bubble_coral`, `dream_portal` |
| 4 Rusty Gauntlet | `industrial_background`, `industrial_geometry`, `bubble_coral`, slingables, buoys / monoliths |
| 5 Astral Leviathan | `biological_background`, `cosmic_dust`, `void_jellyfish`, `starlight_koi`, `bubble_coral`, industrial geometry (whale ribs) |
| 6 Aqua Expanse | `waterfall`, `aquatic_life`, `boss_system`, `galactic_core`, plus koi / coral / jellyfish as flagged |

Typical per-level async chunk sizes (minified): 2–13 KB each.

**Guardrails:** a deferred module must not be statically imported by the entry graph (Vite prints "dynamically imported … but also statically imported by" and folds it back into `index-*.js`). Shared constants belong in an eager module — e.g. `DREAM_ROOM_Y` in `game_config.ts`, `BESTIARY_ENTRIES` in `bestiary_data.ts`. Prefer stubs + `ensure*` / registry install over constructing full managers at boot (aligns with GameContext shrink).

Slingable prototype props load in the background after first click via `ensureSlingableSystems()` — they do not block Level 1 start. Meta UI is prefetched after first click via `prefetchMetaUi()` without blocking start.

### Compile / toolchain (keep; do not thrash)

| Tool | Setting | Notes |
|------|---------|-------|
| AssemblyScript | `asc … --initialMemory 8 --maximumMemory 256 --optimize --enable simd` (the `build:wasm` script) | Only supported WASM backend: collision, Verlet soft-body, fractal noise. Flags and memory floor: [WASM_BACKENDS.md](WASM_BACKENDS.md) |
| C++ WASM | emsdk/docker, `VITE_CPP_WASM` | Research-only (SIMD prototyping, native profiling); never in the default entry or required by `dev`/`build` |
| Vite | `target: 'es2022'` | Keep |
| tsc | `strict: true`, `moduleResolution: bundler` | Keep; no emit |
| Node CI | 24 | Keep |

### Measure

1. `npm run build && npm run check:budget` — prints entry / vendor / initial totals against the ceilings.
2. `npm run preview`, Network → JS: the title load shows `index` + `three` + `audio` only; opening the hub
   or journey map pulls their chunks; later levels pull modules at prefetch / transition.
3. On a device: `npm run perf:capture -- --url <url> --tier desktop|constrained --check`
   (startup marks, transfer, frame-time percentiles, long tasks, heap, resource counts, warm-cache visit).
4. In-game: debug FPS panel (`` ` ``) and `await dogDashDiag()` in the console.

## Per-device budgets (Release 4)

Declared in [`.github/perf-budget.json`](../.github/perf-budget.json) `devices`, checked by
`perf:capture --check`. They were set before optimizing, from the issue's targets.

| | Reference desktop | Constrained device |
|---|---|---|
| Hardware | discrete/recent integrated GPU, AC power, 1920x1080 @ DPR 1 | mid-range phone/tablet or low-power laptop, 390x844 @ DPR 2-3, 4x CPU throttle, slow 4G |
| Frame time p95 | **<= 16.7 ms** | **<= 33.3 ms** |
| Frame time p99 | <= 25 ms | <= 50 ms |
| Long tasks > 50 ms | <= 6 / min | <= 20 / min |
| Time to title (boot complete) | <= 2.5 s | <= 6 s |
| Time to playable (click -> run started, from navigation start) | <= 4.5 s | <= 11 s |
| Initial transfer | <= 1.5 MB | <= 1.5 MB |
| JS heap growth after warm-up (20 min) | <= 40 MB | <= 40 MB |
| Console / page / network errors in a normal flow | 0 | 0 |
| Decoration budgets over cap | 0 | 0 |

The runtime already adapts to a constrained device (dynamic pixel ratio from 1 s FPS samples,
object density 25-100%), so the constrained tier is judged with that on. A tier that needs a different
number must be justified here in writing and in the sign-off, with the measurement that supports it.

**A software renderer is never evidence for these rows.** `perf:capture` marks SwiftShader or fallback
adapters `softwareRenderer: true` and reports the frame-time rows as SKIP (not PASS).
