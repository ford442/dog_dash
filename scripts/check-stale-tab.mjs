#!/usr/bin/env node
// Old-tab / new-deploy check against a REAL host.
//
// Procedure (the script performs the browser half; deploying is yours, in this order):
//   1. Build release A, copy its dist/version.json aside, deploy A to a scratch folder
//        python3 deploy.py --target test --folder dog-dash/preview/stale-tab-check
//   2. Run this script with --phase before   (opens the old tab, records what it loaded)
//      It stays attached to the browser through a state file, so keep the process in the
//      same machine; simpler: run with --phase all and pass --deploy-b-cmd (below).
//   3. Build release B, deploy it to the SAME folder (in place)
//   4. Run with --phase after
//
//   node scripts/check-stale-tab.mjs --url https://host/dog-dash/preview/stale-tab-check/ \
//        --a-version a/version.json --b-version b/version.json \
//        --deploy-b-cmd "cd /path/to/b-checkout && python3 deploy.py --target test --folder dog-dash/preview/stale-tab-check"
//
// Assertions, each reported pass/fail:
//   * old tab (release A) still loads lazy chunks, the WASM and the model after B is deployed
//   * a fresh page in the same browser context (HTTP cache warm) loads ONE consistent release:
//     every JS/WASM/GLB it fetched belongs to A's file list or B's, never a mix, and nothing 404s
//   * a cold context loads release B
//   * the old tab, hidden for > 2 minutes and shown again, is offered a Reload (build_identity.ts)
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values: a } = parseArgs({
    options: {
        url: { type: 'string' },
        'a-version': { type: 'string' },
        'b-version': { type: 'string' },
        'deploy-b-cmd': { type: 'string' },
        chrome: { type: 'string' },
        software: { type: 'boolean', default: true },
        out: { type: 'string' },
    },
});
if (!a.url || !a['a-version'] || !a['b-version'] || !a['deploy-b-cmd']) {
    console.error('usage: check-stale-tab.mjs --url U --a-version A/version.json --b-version B/version.json --deploy-b-cmd "..."');
    process.exit(2);
}
const base = a.url.endsWith('/') ? a.url : `${a.url}/`;
const A = JSON.parse(fs.readFileSync(a['a-version'], 'utf8'));
const B = JSON.parse(fs.readFileSync(a['b-version'], 'utf8'));
const filesA = new Set(Object.keys(A.files));
const filesB = new Set(Object.keys(B.files));
if (A.commit === B.commit) throw new Error('release A and B have the same commit; the check would prove nothing');

const args = ['--enable-unsafe-webgpu', ...(a.software ? ['--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : [])];
const browser = await chromium.launch({ executablePath: a.chrome ?? process.env.PLAYWRIGHT_CHROME_PATH, args });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };

const rel = (u) => { try { const x = new URL(u); const b = new URL(base); return x.origin === b.origin && x.pathname.startsWith(b.pathname) ? x.pathname.slice(b.pathname.length) : null; } catch { return null; } };
const track = (page) => {
    const seen = [];
    page.on('response', (r) => { const p = rel(r.url()); if (p !== null) seen.push({ path: p, status: r.status() }); });
    return seen;
};
const build = (page) => page.evaluate(async () => (await window.dogDashDiag?.())?.build ?? null);
// The test host's proxy intermittently stalls a connection for a minute (HTTP 503 "upstream connect
// error"); a stalled boot is retried with a reload rather than reported as a release problem.
const booted = () => performance.getEntriesByName('dd:boot-complete').length > 0;
async function boot(page) {
    for (let attempt = 1; ; attempt++) {
        try { return await page.waitForFunction(booted, undefined, { timeout: 60_000 }); } catch (error) {
            if (attempt >= 4) throw error;
            console.log(`        (boot stalled on the host, reloading, attempt ${attempt + 1}/4)`);
            await page.reload();
        }
    }
}

// ── before: the old tab, on release A ────────────────────────────────────────
// Software WebGPU (SwiftShader) destroys the device as soon as frames render, which would put every
// page on the device-lost screen. None of this check needs pixels, so frames are off (see tests/hardening).
const noFrames = () => { window.requestAnimationFrame = () => 0; };
const context = await browser.newContext();
if (a.software) await context.addInitScript(noFrames);
const oldTab = await context.newPage();
const oldSeen = track(oldTab);
await oldTab.goto(base);
await boot(oldTab);
const oldBuild = await build(oldTab);
check('old tab booted release A', oldBuild === A.commit, `build ${oldBuild?.slice(0, 12)} vs A ${A.commit.slice(0, 12)}`);

// ── deploy B in place ────────────────────────────────────────────────────────
console.log(`\n$ ${a['deploy-b-cmd']}`);
execSync(a['deploy-b-cmd'], { stdio: 'inherit', env: { ...process.env } });
const live = await (await fetch(`${base}version.json?t=${Date.now()}`)).json();
check('host now serves release B', live.commit === B.commit, `live ${live.commit.slice(0, 12)}`);

// ── old tab keeps working: everything release A references must still resolve ──
// Starting a run needs rendered frames, which software WebGPU cannot provide, so prove the same thing
// from the other side: the tab (still holding A's code) fetches A's hashed files from the host *after* B
// replaced the HTML, and executes a lazy chunk of A that imports further A chunks.
const before = oldSeen.length;
const aOnly = [...filesA].filter((f) => !filesB.has(f));
const pick = (re, n) => [...filesA].filter((f) => re.test(f)).slice(0, n);
const sample = [...new Set([...pick(/\.wasm$/, 1), ...pick(/\.glb$/, 1), ...aOnly.filter((f) => f.endsWith('.js')).slice(0, 12), ...pick(/tutorial_system-.*\.js$/, 1)])];
const fetched = await oldTab.evaluate(async ({ origin, files }) => {
    const out = [];
    for (const f of files) {
        let r;
        for (let attempt = 0; attempt < 6; attempt++) {
            try { r = await fetch(origin + f, { cache: 'no-store' }); if (r.status < 500) break; } catch { /* transient: retry */ }
            await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
        }
        if (!r) { out.push({ f, status: 0, sha: '' }); continue; }
        const bytes = new Uint8Array(await r.arrayBuffer());
        const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
        out.push({ f, status: r.status, sha });
    }
    return out;
}, { origin: base, files: sample });
const bad = fetched.filter((x) => x.status !== 200 || x.sha !== A.files[x.f].sha256);
check(`old tab: ${fetched.length} release-A files (wasm, glb, ${aOnly.length} A-only chunk names) still served after B and byte-identical to A`, bad.length === 0,
    bad.map((x) => `${x.status} ${x.f}`).join(', '));
const lazy = pick(/tutorial_system-.*\.js$/, 1)[0];
const imported = lazy ? await oldTab.evaluate((u) => import(/* @vite-ignore */ u).then((m) => Object.keys(m).length >= 0, (e) => String(e)), base + lazy) : false;
check('old tab: a lazy chunk of A still imports and runs after B was deployed', imported === true, String(imported));
const oldLate = oldSeen.slice(before);
check('old tab: no request 404s', oldLate.every((r) => r.status < 400), oldLate.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.path}`).join(', '));
const faultsOld = await oldTab.evaluate(() => (window.dogDashFaults ?? []).length);
check('old tab: no fault notices raised', faultsOld === 0, `${faultsOld} faults`);

// ── a fresh page in the same context (warm HTTP cache) ───────────────────────
const warm = await context.newPage();
const warmSeen = track(warm);
await warm.goto(base);
await boot(warm);
const warmBuild = await build(warm);
const warmFiles = warmSeen.filter((r) => /\.(js|wasm|glb)$/.test(r.path));
const inA = warmFiles.every((r) => filesA.has(r.path));
const inB = warmFiles.every((r) => filesB.has(r.path));
check('warm-cache page: all assets from ONE release (no A/B mix)', inA || inB,
    inA ? 'all from A (cached HTML)' : inB ? 'all from B' : warmFiles.filter((r) => !filesA.has(r.path) && !filesB.has(r.path)).map((r) => r.path).join(', ') || 'mixed');
check('warm-cache page: no 404s', warmSeen.every((r) => r.status < 400), warmSeen.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.path}`).join(', '));
check('warm-cache page: build id matches the release its assets came from', warmBuild === (inA ? A.commit : B.commit), `build ${warmBuild?.slice(0, 12)}`);
console.log(`        (warm page served ${inA && !inB ? 'release A from cache' : inB && !inA ? 'release B' : 'a shared set'}; HTML cache-control decides which)`);

// ── a cold context loads B ───────────────────────────────────────────────────
const coldContext = await browser.newContext();
if (a.software) await coldContext.addInitScript(noFrames);
const cold = await coldContext.newPage();
const coldSeen = track(cold);
await cold.goto(base);
await boot(cold);
const coldBuild = await build(cold);
check('cold context loads release B', coldBuild === B.commit, `build ${coldBuild?.slice(0, 12)}`);
check('cold context: no 404s', coldSeen.every((r) => r.status < 400));

// ── the old tab, away for > 2 minutes, is told ───────────────────────────────
await oldTab.evaluate(() => {
    const realNow = Date.now;
    let skew = 0;
    Date.now = () => realNow() + skew;
    window.__skew = (ms) => { skew += ms; };
    Object.defineProperty(document, 'visibilityState', { get: () => window.__vis ?? 'visible', configurable: true });
    window.__vis = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    window.__skew(3 * 60 * 1000);
    window.__vis = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
});
const offered = await oldTab.locator('#status-notices').getByText('A newer version of Space Dash is available').waitFor({ timeout: 20_000 }).then(() => true, () => false);
check('old tab, resumed after 3 min hidden, is offered a Reload for release B', offered);

await browser.close();
if (a.out) fs.writeFileSync(a.out, `${JSON.stringify({ a: A.commit, b: B.commit, url: base, results }, null, 2)}\n`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
