/**
 * Headless soak: flies the real simulation (real composition root, real
 * `stepSimulation`, AssemblyScript WASM) through all six chapters, several times
 * in one process, and checks that heap, live GPU geometries/materials, scene
 * size and decoration occupancy return to a plateau instead of climbing.
 *
 *   npm run soak -- [--cycles 3] [--max-steps 60000] [--json out.json]
 *
 * What this is and is not (said plainly, because a soak is easy to oversell):
 *   - It exercises JS-side streaming/cleanup: spawn, cull, dispose, decoration caps,
 *     spatial index, WASM linear memory. It has NO GPU: texture/buffer memory on a real
 *     adapter is not measured here (scripts/perf-capture.mjs reads what a page can).
 *   - The shipped "restart" is `location.reload()`, which discards the whole heap, so a
 *     restart cannot retain memory. A "cycle" here re-seeds and restarts chapter 1 inside
 *     one process, which is a deliberately harsher stress than the product does.
 *   - Health is refilled every step so the run reaches every chapter. Outcomes are
 *     meaningless; only plateau behaviour is.
 *
 * Needs --expose-gc (the npm script passes it) so heap samples are post-collection.
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { installHeadlessEnv } from '../replay/headless_env';
import { analyzePlateau, type PlateauOptions, type PlateauResult } from './plateau';

const { values } = parseArgs({
    options: {
        cycles: { type: 'string', default: '3' },
        'max-steps': { type: 'string', default: '60000' },
        json: { type: 'string' },
        quiet: { type: 'boolean', default: false },
        /** Internal: run exactly one cycle (--cycle N) in this process and write its samples to --json. */
        worker: { type: 'boolean', default: false },
        cycle: { type: 'string', default: '1' },
        /** Diagnostic: print which scene object kinds grew since the previous sample (worker only). */
        histogram: { type: 'boolean', default: false },
        /** Worker only: start the journey at this chapter (compare a direct start with a sequential arrival). */
        'start-chapter': { type: 'string', default: '1' },
    },
});
const CYCLES = Number(values.cycles);
const MAX_STEPS = Number(values['max-steps']);
const budget = JSON.parse(fs.readFileSync(new URL('../../.github/perf-budget.json', import.meta.url), 'utf8')).soak;

/**
 * A chapter's decoration caps are re-derived on entry; instances from the previous chapter are
 * obstacles that drain only as the rocket flies past them (void_root_ball took ~2000 steps in the
 * measured run, always drained). 3600 steps = 60 s of flight: an excess still present after
 * that is a leak, not a drain.
 */
const SETTLE_STEPS = 3600;
/** In-chapter sampling cadence (10 s of simulated time at 1/60 s). */
const SAMPLE_EVERY = 1200;

if (!values.worker) {
    // Driver: every cycle runs in a FRESH process. The product's restart is
    // location.reload(), which discards the whole heap, and startRun() installs
    // the journey layout "once per run": re-entering it inside one process is not
    // a path users can take, so it would measure the harness, not the game.
    const { spawn } = await import('node:child_process');
    const os = await import('node:os');
    const dir = fs.mkdtempSync(`${os.tmpdir()}/soak-`);
    const t0 = Date.now();
    const runCycle = (cycle: number) => new Promise<Record<string, unknown>>((resolve, reject) => {
        const out = `${dir}/cycle-${cycle}.json`;
        const child = spawn(process.execPath, [...process.execArgv, process.argv[1], '--worker', '--cycle', String(cycle), '--max-steps', String(values['max-steps']), '--json', out, ...(values.quiet ? ['--quiet'] : [])], { stdio: ['ignore', 'inherit', 'inherit'] });
        child.on('exit', (code) => {
            if (!fs.existsSync(out)) return reject(new Error(`cycle ${cycle} worker exited ${code} without output`));
            resolve(JSON.parse(fs.readFileSync(out, 'utf8')));
        });
    });
    // Cycles are independent processes, so they can overlap; heap numbers do not depend on timing.
    const parallel = Math.max(1, Math.min(Number(CYCLES), os.availableParallelism() - 1));
    const results: Array<Record<string, unknown>> = [];
    for (let i = 0; i < CYCLES; i += parallel) {
        const batch = Array.from({ length: Math.min(parallel, CYCLES - i) }, (_, k) => runCycle(i + k + 1));
        results.push(...await Promise.all(batch));
    }
    const samples = results.flatMap((r) => r.samples as Sample[]);
    const steps = results.reduce((n, r) => n + (r.steps as number), 0);
    await report(samples, steps, (Date.now() - t0) / 1000);
}

if (typeof globalThis.gc !== 'function') {
    console.error('soak: run with --expose-gc (npm run soak does)');
    process.exit(2);
}

installHeadlessEnv();
const realLog = console.log;
const realWarn = console.warn;
const realError = console.error;
const expected = /Audio not supported|rocket GLB|placeholder rocket|"atan2" is overloaded/;
console.log = () => {};
console.warn = (...a: unknown[]) => { if (!expected.test(a.map(String).join(' '))) realWarn(...a); };
console.error = (...a: unknown[]) => { if (!expected.test(a.map(String).join(' '))) realError(...a); };

const { composeGameContext } = await import('../../src/main/startup');
const { startRun } = await import('../../src/main/input_bindings');
const { stepSimulation } = await import('../../src/main/sim_step');
const { applySimInput } = await import('../../src/main/sim_input');
const { ensureLevelSystemsForLevel, ensureSlingableSystems } = await import('../../src/level_systems_loader');
const { onPlayerLoaded } = await import('../../src/player_loader');
const { playerState, setGameStarted } = await import('../../src/game_config');
const runtime = await import('../../src/game_runtime');
const { decorationBudget } = await import('../../src/decoration_budget');
const { createDefaultRunSeed } = await import('../../src/run_seed');
const { GhostAction } = await import('../../src/ghost_run/types');
const { getLevelSpan } = await import('../../src/depth_layers');
if (process.env.SOAK_HIST_DUMP) {
    // Diagnostic only: remember which source line added every PointLight, to name the owner of leftovers.
    const THREE = await import('three');
    const add = THREE.Object3D.prototype.add;
    THREE.Object3D.prototype.add = function (this: unknown, ...objects: Array<{ isPointLight?: boolean; userData: Record<string, unknown> }>) {
        for (const o of objects) {
            if ((o?.isPointLight || (o as { isGroup?: boolean })?.isGroup) && !o.userData.__site) {
                o.userData.__site = (new Error().stack ?? '').split('\n').slice(2, 7).map((l) => l.replace(/^\s*at\s+/, '').replace(/\(?file:\/\/.*?\/src\//, '(')).join(' < ');
            }
        }
        return add.apply(this as never, objects as never) as never;
    } as typeof add;
}

await composeGameContext({ headless: true });
const game = runtime.game;
await new Promise<void>((resolve) => onPlayerLoaded(() => resolve()));
for (let level = 1; level <= 6; level++) {
    game.saveManager.unlockLevel(level);
    await ensureLevelSystemsForLevel(level);
}
await ensureSlingableSystems();
setGameStarted(true);

type Sample = {
    cycle: number;
    chapter: number;
    step: number;
    heapMb: number;
    wasmMb: number;
    /** Unique geometries / materials reachable from the scene (the retained-GPU-resource proxy; headless has no renderer counters). */
    geometries: number;
    materials: number;
    sceneObjects: number;
    decorations: number;
    decorationsOverCap: string[];
    overCapDetail: string[];
    /** At least SETTLE_STEPS since the last chapter change: only settled samples are held to the decoration caps. */
    settled: boolean;
};

let lastHistogram = new Map<string, number>();
function printHistogram(step: number): void {
    const now = new Map<string, number>();
    game.scene.traverse((o) => {
        const key = `${o.type}:${o.name || o.constructor.name}`;
        now.set(key, (now.get(key) ?? 0) + 1);
    });
    const grew = [...now.entries()].map(([k, n]) => [k, n - (lastHistogram.get(k) ?? 0), n] as const).filter(([, d]) => d > 20).sort((a, b) => b[1] - a[1]).slice(0, 8);
    realLog(`  step ${step} x=${game.player?.position.x.toFixed(0)} boss=${playerState.bossActive} growth: ${grew.map(([k, d, n]) => `${k} +${d} (${n})`).join(', ') || 'none'}`);
    if (process.env.SOAK_HIST_DUMP) {
        // Where do the anonymous accumulators live, and are they left behind the rocket?
        const px = game.player?.position.x ?? 0;
        const v = new (game.player!.position.constructor as new () => { x: number })();
        const siteCounts = new Map<string, number>();
        const stale: Record<string, { n: number; behind: number; parents: Record<string, number> }> = {};
        game.scene.traverse((o) => {
            if (o.type !== 'PointLight' && !(o.type === 'Mesh' && !o.name) && !(o.type === 'Group' && !o.name)) return;
            (o as unknown as { getWorldPosition(t: unknown): unknown }).getWorldPosition(v);
            const e = (stale[o.type] ??= { n: 0, behind: 0, parents: {} });
            e.n++;
            if (v.x < px - 250) {
                e.behind++;
                let owner: { userData: { __site?: string }; parent: unknown } | null = o as never;
                while (owner && !owner.userData.__site) owner = owner.parent as never;
                const site = owner?.userData.__site ? `[${o.type}] ${owner.userData.__site}` : undefined;
                if (site) siteCounts.set(site, (siteCounts.get(site) ?? 0) + 1);
            }
            const pk = `${o.parent?.type}:${o.parent?.name || o.parent?.constructor.name}`;
            e.parents[pk] = (e.parents[pk] ?? 0) + 1;
        });
        for (const [site, n] of [...siteCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) realLog(`    stale light/group x${n} added by: ${site.slice(0, 330)}`);
        for (const [k, e] of Object.entries(stale)) {
            const top = Object.entries(e.parents).sort((x, y) => y[1] - x[1]).slice(0, 4).map(([n, c]) => `${n}=${c}`).join(' ');
            realLog(`    ${k}: ${e.n} total, ${e.behind} more than 250 behind the rocket (x=${px.toFixed(0)}); parents: ${top}`);
        }
    }
    if (process.env.SOAK_HIST_DUMP) fs.writeFileSync(`${process.env.SOAK_HIST_DUMP}.${step}.json`, JSON.stringify(Object.fromEntries(now)));
    lastHistogram = now;
}

function sample(cycle: number, chapter: number, step: number, settled: boolean): Sample {
    if (values.histogram) printHistogram(step);
    globalThis.gc!();
    globalThis.gc!();
    let sceneObjects = 0;
    const geometries = new Set<string>();
    const materials = new Set<string>();
    game.scene.traverse((o) => {
        sceneObjects++;
        const m = o as unknown as { geometry?: { uuid: string }; material?: { uuid: string } | Array<{ uuid: string }> };
        if (m.geometry) geometries.add(m.geometry.uuid);
        if (Array.isArray(m.material)) m.material.forEach((x) => materials.add(x.uuid));
        else if (m.material) materials.add(m.material.uuid);
    });
    const snap = decorationBudget.getSnapshot();
    return {
        cycle, chapter, step, settled,
        heapMb: process.memoryUsage().heapUsed / 2 ** 20,
        wasmMb: ((game.wasmMemory?.buffer.byteLength) ?? 0) / 2 ** 20,
        geometries: geometries.size,
        materials: materials.size,
        sceneObjects,
        decorations: snap.reduce((s, d) => s + d.currentActive, 0),
        decorationsOverCap: snap.filter((d) => d.currentActive > d.maxActive).map((d) => d.id),
        overCapDetail: snap.filter((d) => d.currentActive > d.maxActive).map((d) => `${d.id} ${d.currentActive}/${d.maxActive} (cycle ${cycle}, chapter ${chapter}, step ${step}${settled ? '' : ', unsettled'})`),
    };
}

const samples: Sample[] = [];
const t0 = Date.now();
const cycle = Number(values.cycle);

// A distinct, fixed seed per cycle: the soak itself is reproducible.
const seed = { ...createDefaultRunSeed(), rngSeed: 0x50a4c0de + cycle };
await startRun(seed, Number(values['start-chapter']), { loadGhost: false, skipUnlockCheck: true });
let lastChapter = game.levelManager.currentLevel;
let step = 0;
let sinceChapter = 0;
let finished = false;
while (step < MAX_STEPS && !finished) {
    playerState.health = playerState.maxHealth;
    // Hold thrust in a slow wave and keep firing: enough to stream through and cull everything.
    const climb = Math.floor(step / 90) % 2 === 0;
    applySimInput((climb ? GhostAction.UP : GhostAction.DOWN) | (step % 6 === 0 ? GhostAction.FIRE : 0));
    stepSimulation();
    step++;
    sinceChapter++;
    const chapter = game.levelManager.currentLevel;
    if (chapter !== lastChapter) {
        // The step the chapter flips: caps were just re-derived, leftovers still draining.
        samples.push(sample(cycle, lastChapter, step, false));
        lastChapter = chapter;
        sinceChapter = 0;
    } else if (sinceChapter > 0 && sinceChapter % SAMPLE_EVERY === 0) {
        samples.push(sample(cycle, chapter, step, sinceChapter >= SETTLE_STEPS));
    }
    // The product ends the run at the Moon (victory sequence, then a reload); the finish check lives in the
    // render loop, which this headless harness does not run, so stop at the journey's end ourselves.
    if (playerState.hasWon || (game.player && game.player.position.x >= getLevelSpan(6).endX)) finished = true;
}
samples.push(sample(cycle, game.levelManager.currentLevel, step, sinceChapter >= SETTLE_STEPS));
console.log = realLog;
realLog(`cycle ${cycle}: ${step} steps${finished ? '' : ' (step cap reached, finish line not reached)'}, last chapter ${game.levelManager.currentLevel}, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
fs.writeFileSync(values.json!, JSON.stringify({ cycle, steps: step, samples }));
process.exit(0);

async function report(samples: Sample[], totalSteps: number, seconds: number): Promise<never> {
    const perCycle = (pick: (s: Sample) => number): number[][] =>
        Array.from({ length: CYCLES }, (_, c) => samples.filter((s) => s.cycle === c + 1).map(pick));

    const heapOpts: PlateauOptions = {
        tolerance: { absolute: budget.maxHeapGrowthPerCycleMb, relative: 0.05 },
        maxMonotonicRunCycles: budget.maxMonotonicRunCycles,
        risePerCycle: 2,
    };
    const countOpts: PlateauOptions = { tolerance: { absolute: 8, relative: 0.1 }, maxMonotonicRunCycles: budget.maxMonotonicRunCycles, risePerCycle: 3, risePerCycleRelative: 0.02 };

    const metrics: Record<string, PlateauResult> = {
        'JS heap (MB, post-GC)': analyzePlateau(perCycle((s) => s.heapMb), heapOpts),
        'WASM linear memory (MB)': analyzePlateau(perCycle((s) => s.wasmMb), { ...heapOpts, tolerance: { absolute: 1, relative: 0 } }),
        'scene geometries': analyzePlateau(perCycle((s) => s.geometries), countOpts),
        'scene materials': analyzePlateau(perCycle((s) => s.materials), countOpts),
        'scene objects': analyzePlateau(perCycle((s) => s.sceneObjects), countOpts),
        'decorations active': analyzePlateau(perCycle((s) => s.decorations), countOpts),
    };
    const settledOver = samples.filter((s) => s.settled && s.decorationsOverCap.length);

    console.log(`\nsoak: ${CYCLES} cycles (one fresh process each, like a reload), ${totalSteps} fixed steps (${(totalSteps / 60 / 60).toFixed(1)} simulated minutes) in ${seconds.toFixed(0)}s\n`);
    console.log('metric'.padEnd(26) + 'warm-up band'.padEnd(24) + 'limit'.padEnd(10) + 'per-cycle peak'.padEnd(34) + 'verdict');
    let failed = false;
    for (const [name, r] of Object.entries(metrics)) {
        failed ||= !r.ok;
        console.log(
            name.padEnd(26) +
            `${r.band.min.toFixed(1)}..${r.band.max.toFixed(1)}`.padEnd(24) +
            r.limit.toFixed(1).padEnd(10) +
            r.cycles.map((c) => c.max.toFixed(1)).join(' / ').padEnd(34) +
            (r.ok ? 'plateau' : 'GROWTH'),
        );
        for (const v of r.violations) console.log(`    ! ${v}`);
    }
    // Within-cycle shape: the one place a real in-page leak can hide (chapter to chapter, no reload).
    for (let c = 1; c <= CYCLES; c++) {
        const own = samples.filter((s) => s.cycle === c);
        const byChapter = new Map<number, Sample[]>();
        for (const s of own) byChapter.set(s.chapter, [...(byChapter.get(s.chapter) ?? []), s]);
        const line = [...byChapter.entries()].map(([ch, ss]) => `ch${ch} ${Math.max(...ss.map((x) => x.heapMb)).toFixed(0)}MB/${Math.max(...ss.map((x) => x.sceneObjects))}obj`).join('  ');
        console.log(`cycle ${c} peak per chapter: ${line}`);
    }
    if (settledOver.length) {
        failed = true;
        console.log('decoration budgets exceeded their caps after the chapter settled:');
        for (const d of [...new Set(settledOver.flatMap((x) => x.overCapDetail))]) console.log(`    ! ${d}`);
    } else console.log(`decoration budgets: no cap exceeded at any settled sample (${samples.filter((s) => s.settled).length} samples; transitional drain after a cap drop is not counted)`);

    if (values.json) fs.writeFileSync(values.json, `${JSON.stringify({ cycles: CYCLES, totalSteps, samples, metrics }, null, 2)}\n`);
    process.exit(failed ? 1 : 0);
}
