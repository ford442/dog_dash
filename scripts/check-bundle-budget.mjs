#!/usr/bin/env node
// Enforces the bundle section of .github/perf-budget.json against a built dist/.
//
//   node scripts/check-bundle-budget.mjs [--dist dist] [--budget .github/perf-budget.json] [--json out.json]
//
// "Initial load" is what a cold visit must download before the title screen can
// run: the entry script plus every chunk reachable from it through STATIC
// imports (what <link rel=modulepreload> lists, followed transitively). Lazy
// chunks reached through import() are not counted, which is the point: a chunk
// that creeps into the static graph shows up here, and so does a lazy-only
// module that a manualChunks rule drags in.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const KB = 1000;
/** kB to two decimals from an exact byte count, rounded half-up like Vite's reporter (214,755 B -> 214.76). */
export const kb2 = (bytes) => Math.round(bytes / 10) / 100;
export const gzipBytes = (buf) => zlib.gzipSync(buf).length;

/** Static chunk imports of an ES module chunk, as emitted by Rollup (minified or not). */
export function staticImports(code) {
    const found = new Set();
    for (const m of code.matchAll(/\bfrom\s*["'](\.\/[^"']+\.js)["']/g)) found.add(m[1]);
    for (const m of code.matchAll(/(?:^|[;}\n])\s*import\s*["'](\.\/[^"']+\.js)["']/g)) found.add(m[1]);
    return [...found];
}

/** Entry script + modulepreload hrefs from the built index.html (relative to dist). */
export function htmlRoots(html) {
    const entry = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/)?.[1];
    const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)].map((m) => m[1]);
    return { entry, preloads };
}

export function measure(dist) {
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    const { entry, preloads } = htmlRoots(html);
    if (!entry) throw new Error('no module <script> in dist/index.html');
    const norm = (p) => path.posix.normalize(p.replace(/^\.\//, ''));
    const queue = [norm(entry), ...preloads.map(norm)];
    const initial = new Map();
    while (queue.length) {
        const rel = queue.shift();
        if (initial.has(rel)) continue;
        const file = path.join(dist, rel);
        const buf = fs.readFileSync(file);
        initial.set(rel, { rawBytes: buf.length, gzipBytes: gzipBytes(buf), rawKb: kb2(buf.length), gzipKb: kb2(gzipBytes(buf)) });
        for (const dep of staticImports(buf.toString('utf8'))) {
            queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), dep)));
        }
    }
    const chunks = [...initial.entries()].map(([file, v]) => ({ file, ...v }));
    const vendor = chunks.filter((c) => /(^|\/)three-[\w-]+\.js$/.test(c.file));
    const entryChunk = chunks.find((c) => c.file === norm(entry));
    const assetsDir = path.join(dist, 'assets');
    const assets = {};
    for (const f of fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir) : []) {
        if (/\.(wasm|glb)$/.test(f)) assets[f] = fs.statSync(path.join(assetsDir, f)).size / KB;
    }
    return {
        entry: entryChunk,
        vendorGzipKb: kb2(vendor.reduce((a, c) => a + c.gzipBytes, 0)),
        initialJsGzipKb: kb2(chunks.reduce((a, c) => a + c.gzipBytes, 0)),
        initialJsRawKb: kb2(chunks.reduce((a, c) => a + c.rawBytes, 0)),
        initialJsRequests: chunks.length,
        largestInitialRawKb: Math.max(...chunks.map((c) => c.rawKb)),
        chunks,
        assets,
        unversioned: ['build/optimized.wasm', 'rocket.glb'].filter((f) => fs.existsSync(path.join(dist, f))),
    };
}

const globToRegExp = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);

export function evaluate(m, budget) {
    const b = budget.bundle;
    const problems = [];
    const over = (name, actual, limit, unit = 'kB') => {
        if (actual > limit) problems.push(`${name}: ${actual.toFixed(2)} ${unit} > ${limit} ${unit}`);
    };
    over('entry gzip', m.entry.gzipKb, b.entryGzipKb);
    over('vendor (three) gzip', m.vendorGzipKb, b.vendorGzipKb);
    over('initial JS gzip', m.initialJsGzipKb, b.initialJsGzipKb);
    over('initial JS requests', m.initialJsRequests, b.initialJsRequests, 'requests');
    over('largest initial chunk (raw)', m.largestInitialRawKb, b.maxInitialChunkRawKb);
    for (const c of m.chunks) {
        const hit = b.forbiddenInInitialLoad.find((p) => c.file.includes(p));
        if (hit) problems.push(`lazy chunk in the initial load: ${c.file} (matches "${hit}")`);
    }
    for (const [glob, limit] of Object.entries(b.assetRawKb)) {
        const re = globToRegExp(glob);
        const matches = Object.entries(m.assets).filter(([f]) => re.test(f));
        if (matches.length !== 1) problems.push(`asset ${glob}: expected exactly 1 content-hashed file, found ${matches.length}`);
        for (const [f, kb] of matches) over(`asset ${f}`, kb, limit);
    }
    for (const f of m.unversioned) problems.push(`unversioned ${f} is in the artifact (must be content-hashed)`);
    return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const { values } = parseArgs({
        options: {
            dist: { type: 'string', default: 'dist' },
            budget: { type: 'string', default: '.github/perf-budget.json' },
            json: { type: 'string' },
        },
    });
    const budget = JSON.parse(fs.readFileSync(values.budget, 'utf8'));
    const m = measure(values.dist);
    const b = budget.bundle;
    const base = budget.baselineBeforeRelease4;
    const row = (label, actual, limit, before) =>
        console.log(`${label.padEnd(24)} ${actual.toFixed(2).padStart(9)} / ${String(limit).padStart(7)}   (before: ${before ?? 'n/a'})`);
    console.log('bundle budget (gzip kB unless noted)        actual /  ceiling');
    row('entry', m.entry.gzipKb, b.entryGzipKb, base.entryGzipKb);
    row('vendor three', m.vendorGzipKb, b.vendorGzipKb, base.vendorGzipKb);
    row('initial JS total', m.initialJsGzipKb, b.initialJsGzipKb, base.initialJsGzipKb);
    row('initial JS requests', m.initialJsRequests, b.initialJsRequests, base.initialJsRequests);
    for (const c of m.chunks) console.log(`  initial: ${c.file.padEnd(34)} raw ${c.rawKb.toFixed(1).padStart(8)}  gzip ${c.gzipKb.toFixed(2).padStart(7)}`);
    for (const [f, kb] of Object.entries(m.assets)) console.log(`  asset:   ${f.padEnd(34)} raw ${kb.toFixed(1).padStart(8)}`);
    if (values.json) fs.writeFileSync(values.json, `${JSON.stringify(m, null, 2)}\n`);
    const problems = evaluate(m, budget);
    if (problems.length) {
        console.error('\nBUNDLE BUDGET FAILED');
        for (const p of problems) console.error(`  - ${p}`);
        process.exit(1);
    }
    console.log('\nbundle budget OK');
}
