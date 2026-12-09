#!/usr/bin/env node
// Captures startup, frame-time, memory and resource numbers from a running
// build in a real browser, and optionally checks them against
// .github/perf-budget.json (devices.<tier>).
//
//   npm run perf:capture -- --url https://host/dog-dash/preview/abc/ --label "M2 Air, Chrome 140" \
//       --tier desktop --viewport 1920x1080 --dpr 1 --seconds 120 --out perf/desktop.json --check
//
//   constrained phone profile (emulated viewport + CPU/network throttling on a real GPU):
//       --tier constrained --viewport 390x844 --dpr 3 --mobile --cpu 4 --network slow4g
//
// Honesty rules baked in:
//   * Frame time is only judged when the page reports a real WebGPU adapter. With --software
//     (SwiftShader) or a fallback adapter the numbers are recorded but flagged
//     "not representative" and the frame-time checks are SKIPPED, never passed.
//   * An early game over truncates the sampling window and is reported.
//   * Nothing here launches or re-probes a GPU device of its own; the page does that once.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values: a } = parseArgs({
    options: {
        url: { type: 'string' },
        label: { type: 'string', default: '' },
        tier: { type: 'string', default: 'desktop' },
        viewport: { type: 'string', default: '1920x1080' },
        dpr: { type: 'string', default: '1' },
        mobile: { type: 'boolean', default: false },
        network: { type: 'string', default: 'none' },
        cpu: { type: 'string', default: '1' },
        seconds: { type: 'string', default: '60' },
        warmup: { type: 'string', default: '5' },
        chrome: { type: 'string' },
        software: { type: 'boolean', default: false },
        'chrome-arg': { type: 'string', multiple: true, default: [] },
        out: { type: 'string' },
        check: { type: 'boolean', default: false },
        budget: { type: 'string', default: '.github/perf-budget.json' },
        'no-input': { type: 'boolean', default: false },
        'no-gameplay': { type: 'boolean', default: false },
    },
});
if (!a.url) {
    console.error('usage: perf-capture.mjs --url URL [--label TEXT] [--tier desktop|constrained] [--viewport WxH] [--dpr N] [--mobile] [--network none|fast4g|slow4g] [--cpu N] [--seconds N] [--out file.json] [--check]');
    process.exit(2);
}

const NETWORKS = {
    none: null,
    // latency ms, bytes/s. slow4g matches Lighthouse's "slow 4G" (150 ms RTT, 1.6 Mbps down / 750 kbps up).
    fast4g: { latency: 40, downloadThroughput: 1_125_000, uploadThroughput: 1_125_000 },
    slow4g: { latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750 },
};
if (!(a.network in NETWORKS)) throw new Error(`unknown --network ${a.network}`);
const [vw, vh] = a.viewport.split('x').map(Number);
const dpr = Number(a.dpr);
const cpu = Number(a.cpu);
const seconds = Number(a.seconds);
const warmup = Number(a.warmup);

const SWIFTSHADER = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-webgpu-adapter=swiftshader'];
const args = ['--enable-unsafe-webgpu', '--enable-precise-memory-info', '--js-flags=--expose-gc', ...(a.software ? SWIFTSHADER : []), ...a['chrome-arg']];

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null);
const round = (n, d = 2) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ executablePath: a.chrome ?? process.env.PLAYWRIGHT_CHROME_PATH, args, headless: !process.env.PERF_HEADED });
const context = await browser.newContext({
    viewport: { width: vw, height: vh },
    deviceScaleFactor: dpr,
    isMobile: a.mobile,
    hasTouch: a.mobile,
});

const INIT = () => {
    const perf = { frames: [], long: [] };
    window.__perf = perf;
    let last = 0;
    const tick = (t) => {
        if (last && perf.frames.length < 400_000) perf.frames.push(t, t - last);
        last = t;
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
        new PerformanceObserver((list) => {
            for (const e of list.getEntries()) perf.long.push([e.startTime, e.duration]);
        }).observe({ type: 'longtask', buffered: true });
    } catch { /* longtask unsupported */ }
};
await context.addInitScript(INIT);

async function loadMetrics(page, label) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Performance.enable');
    const net = NETWORKS[a.network];
    if (net) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...net });
    if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
    const requests = new Map();
    cdp.on('Network.responseReceived', (e) => requests.set(e.requestId, { url: e.response.url, status: e.response.status, mime: e.response.mimeType, fromCache: e.response.fromDiskCache || e.response.fromServiceWorker || false, encoding: e.response.headers['content-encoding'] ?? e.response.headers['Content-Encoding'] ?? null, cacheControl: e.response.headers['cache-control'] ?? e.response.headers['Cache-Control'] ?? null, bytes: 0 }));
    cdp.on('Network.loadingFinished', (e) => { const r = requests.get(e.requestId); if (r) r.bytes = e.encodedDataLength; });
    return { cdp, requests, label };
}

function summariseRequests(requests) {
    const list = [...requests.values()];
    const kind = (r) => (/\.js(\?|$)/.test(r.url) ? 'js' : /\.wasm/.test(r.url) ? 'wasm' : /\.glb/.test(r.url) ? 'glb' : /\.html?(\?|$)|\/$/.test(r.url) ? 'html' : 'other');
    const by = {};
    for (const r of list) {
        const k = kind(r);
        by[k] ??= { requests: 0, transferKb: 0, cached: 0 };
        by[k].requests++;
        by[k].transferKb += r.bytes / 1000;
        if (r.fromCache) by[k].cached++;
    }
    for (const v of Object.values(by)) v.transferKb = round(v.transferKb);
    return {
        requests: list.length,
        transferKb: round(list.reduce((s, r) => s + r.bytes, 0) / 1000),
        fromCache: list.filter((r) => r.fromCache).length,
        failed: list.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.url}`),
        byKind: by,
        uncompressedText: list.filter((r) => /javascript|wasm|html/.test(r.mime ?? '') && !r.encoding && r.bytes > 4096).map((r) => r.url),
    };
}

// ── Cold visit ───────────────────────────────────────────────────────────────
const errors = { console: [], page: [], requestFailed: [] };
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.console.push(m.text()); });
page.on('pageerror', (e) => errors.page.push(e.message));
page.on('requestfailed', (r) => errors.requestFailed.push(`${r.failure()?.errorText} ${r.url()}`));
const cold = await loadMetrics(page, 'cold');
const navStart = Date.now();
await page.goto(a.url, { waitUntil: 'load' });
const loadMs = Date.now() - navStart;

const probe = await page.waitForFunction(() => window.webgpuProbe, undefined, { timeout: 60_000 }).then((h) => h.jsonValue()).catch(() => null);
const bootComplete = await page.waitForFunction(() => performance.getEntriesByName('dd:boot-complete')[0]?.startTime ?? null, undefined, { timeout: 120_000 }).then((h) => h.jsonValue()).catch(() => null);

const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null;
    return { domContentLoaded: n?.domContentLoadedEventEnd ?? null, load: n?.loadEventEnd ?? null, fcp, firstFrame: performance.getEntriesByName('dd:first-frame')[0]?.startTime ?? null };
});

const adapter = probe?.adapter ?? null;
const softwareRenderer = a.software || !probe?.ok || !adapter || /swiftshader|llvmpipe|software/i.test(`${adapter.architecture} ${adapter.description} ${adapter.vendor}`);

const report = {
    capturedAt: new Date().toISOString(),
    label: a.label,
    url: a.url,
    tier: a.tier,
    environment: {
        browser: `${browser.browserType().name()} ${browser.version()}`,
        userAgent: await page.evaluate(() => navigator.userAgent),
        platform: `${os.platform()} ${os.release()} ${os.arch()}, ${os.cpus().length}x ${os.cpus()[0]?.model ?? 'cpu'}, ${Math.round(os.totalmem() / 2 ** 30)} GiB`,
        webgpu: probe ? { ok: probe.ok, browser: probe.browser, stage: probe.stage ?? null, reason: probe.reason ?? null, adapter } : null,
        softwareRenderer,
        viewport: `${vw}x${vh}`,
        devicePixelRatio: dpr,
        mobileEmulation: a.mobile,
        network: a.network,
        cpuThrottle: cpu,
        powerMode: process.env.PERF_POWER_MODE ?? 'not recorded (set PERF_POWER_MODE=ac|battery|saver)',
        headless: !process.env.PERF_HEADED,
    },
    startup: {
        loadEventMs: round(nav.load),
        domContentLoadedMs: round(nav.domContentLoaded),
        firstContentfulPaintMs: round(nav.fcp),
        timeToTitleMs: round(bootComplete),
        firstFrameMs: round(nav.firstFrame),
        wallClockToLoadMs: loadMs,
        timeToPlayableMs: null,
    },
    transfer: null,
    gameplay: null,
    memory: null,
    errors: null,
    warmVisit: null,
};

if (!probe?.ok) {
    report.gameplay = { skipped: `no WebGPU: ${probe?.stage ?? 'probe missing'} — ${probe?.reason ?? ''}` };
}

// ── Gameplay window ──────────────────────────────────────────────────────────
if (probe?.ok && !a['no-gameplay']) {
    const clickAt = await page.evaluate(() => performance.now());
    await page.locator('#instructions').click();
    const runStarted = await page.waitForFunction(() => performance.getEntriesByName('dd:run-started')[0]?.startTime ?? null, undefined, { timeout: 180_000, polling: 100 })
        .then((h) => h.jsonValue()).catch(() => null);
    report.startup.timeToPlayableMs = runStarted == null ? null : round(runStarted);
    report.startup.clickToPlayableMs = runStarted == null ? null : round(runStarted - clickAt);
    report.transfer = summariseRequests(cold.requests);

    if (runStarted != null) {
        // Representative-ish input: hold/release thrust and fire, no pathing. Death ends the window early.
        let stop = false;
        const driver = a['no-input'] ? Promise.resolve() : (async () => {
            while (!stop) {
                await page.keyboard.down('Space'); await sleep(700);
                await page.keyboard.press('Enter');
                await page.keyboard.up('Space'); await sleep(500);
                await page.keyboard.press('Enter');
            }
        })();
        await sleep(warmup * 1000);
        const winStart = await page.evaluate(() => performance.now());
        const heap = [];
        const diags = [];
        let endedEarly = null;
        const t0 = Date.now();
        while ((Date.now() - t0) / 1000 < seconds) {
            const s = await page.evaluate(async () => ({
                heapMb: performance.memory ? performance.memory.usedJSHeapSize / 2 ** 20 : null,
                diag: (await window.dogDashDiag?.()) ?? null,
            }));
            heap.push(s.heapMb);
            diags.push(s.diag);
            if (s.diag && s.diag.playerHealth !== undefined && s.diag.playerHealth <= 0) { endedEarly = 'player died (game over)'; break; }
            await sleep(2000);
        }
        stop = true;
        await driver.catch(() => {});
        const winEnd = await page.evaluate(() => performance.now());
        const raw = await page.evaluate(() => ({ frames: window.__perf.frames, long: window.__perf.long }));

        const dts = [];
        for (let i = 0; i < raw.frames.length; i += 2) if (raw.frames[i] >= winStart && raw.frames[i] <= winEnd) dts.push(raw.frames[i + 1]);
        dts.sort((x, y) => x - y);
        const longTasks = raw.long.filter(([t]) => t >= winStart && t <= winEnd);
        const minutes = (winEnd - winStart) / 60_000;
        report.gameplay = {
            windowSeconds: round((winEnd - winStart) / 1000, 1),
            endedEarly,
            frames: dts.length,
            fpsMean: round(dts.length / ((winEnd - winStart) / 1000), 1),
            frameTimeMs: { p50: round(percentile(dts, 50)), p95: round(percentile(dts, 95)), p99: round(percentile(dts, 99)), max: round(dts.at(-1) ?? null) },
            over33msPct: round((dts.filter((d) => d > 33.4).length / Math.max(1, dts.length)) * 100, 1),
            over50msPct: round((dts.filter((d) => d > 50).length / Math.max(1, dts.length)) * 100, 1),
            longTasksOver50Ms: longTasks.length,
            longTasksPerMinute: round(longTasks.length / Math.max(minutes, 1e-9), 1),
            longestTaskMs: round(Math.max(0, ...longTasks.map(([, d]) => d))),
        };
        const heapVals = heap.filter((v) => v != null);
        const firstDiag = diags.find(Boolean);
        const lastDiag = [...diags].reverse().find(Boolean);
        report.memory = {
            jsHeapMb: heapVals.length ? { first: round(heapVals[0]), last: round(heapVals.at(-1)), max: round(Math.max(...heapVals)), growth: round(heapVals.at(-1) - heapVals[0]) } : null,
            note: 'JS heap only (performance.memory). GPU memory is not readable from a page; resource counts below are the proxy.',
            resourcesFirst: firstDiag ?? null,
            resourcesLast: lastDiag ?? null,
            decorationsOverCap: [...new Set(diags.flatMap((d) => d?.decorationsOverCap ?? []))],
        };
    }
}
if (!report.transfer) report.transfer = summariseRequests(cold.requests);

// ── Warm visit (cache behaviour) ─────────────────────────────────────────────
{
    const warmPage = await context.newPage();
    const warm = await loadMetrics(warmPage, 'warm');
    await warmPage.goto(a.url, { waitUntil: 'load' });
    await warmPage.waitForFunction(() => performance.getEntriesByName('dd:boot-complete').length > 0 || window.webgpuProbe, undefined, { timeout: 60_000 }).catch(() => {});
    report.warmVisit = summariseRequests(warm.requests);
    await warmPage.close();
}

report.errors = { ...errors, total: errors.console.length + errors.page.length + errors.requestFailed.length };
await browser.close();

// ── Budget check ─────────────────────────────────────────────────────────────
function evaluate(rep, budget) {
    const b = budget.devices[rep.tier];
    if (!b) throw new Error(`no devices.${rep.tier} in the budget`);
    const rows = [];
    const row = (name, actual, limit, kind = 'max') => {
        if (actual == null) rows.push({ name, actual: null, limit, status: 'SKIP', why: 'not measured' });
        else rows.push({ name, actual, limit, status: (kind === 'max' ? actual <= limit : actual >= limit) ? 'PASS' : 'FAIL' });
    };
    row('time to title (ms)', rep.startup.timeToTitleMs, b.timeToTitleMs);
    row('time to playable (ms)', rep.startup.timeToPlayableMs, b.timeToPlayableMs);
    row('initial transfer (kB)', rep.transfer?.transferKb, b.initialTransferKb);
    const g = rep.gameplay;
    if (rep.environment.softwareRenderer) {
        for (const n of ['frame time p95 (ms)', 'frame time p99 (ms)', 'long tasks / min']) rows.push({ name: n, actual: null, limit: null, status: 'SKIP', why: 'software renderer: not representative of a device' });
    } else if (g?.frameTimeMs) {
        row('frame time p95 (ms)', g.frameTimeMs.p95, b.frameTimeP95Ms);
        row('frame time p99 (ms)', g.frameTimeMs.p99, b.frameTimeP99Ms);
        row('long tasks / min', g.longTasksPerMinute, b.longTasksOver50MsPerMinute);
    } else {
        for (const n of ['frame time p95 (ms)', 'frame time p99 (ms)', 'long tasks / min']) rows.push({ name: n, actual: null, limit: null, status: 'SKIP', why: g?.skipped ?? 'no gameplay window' });
    }
    row('JS heap growth (MB)', rep.memory?.jsHeapMb?.growth, b.jsHeapGrowthAfterWarmupMb);
    row('errors (console/page/network)', rep.errors.total, 0);
    row('decorations over cap', rep.memory?.decorationsOverCap?.length ?? 0, 0);
    return rows;
}

if (a.out) {
    fs.mkdirSync(path.dirname(a.out), { recursive: true });
}
if (a.check) {
    report.budgetCheck = evaluate(report, JSON.parse(fs.readFileSync(a.budget, 'utf8')));
}
if (a.out) fs.writeFileSync(a.out, `${JSON.stringify(report, null, 2)}\n`);

console.log(JSON.stringify(report, null, 2));
if (a.check) {
    console.log('\nbudget check');
    for (const r of report.budgetCheck) console.log(`  ${r.status.padEnd(5)} ${r.name.padEnd(32)} ${String(r.actual ?? '-').padStart(10)} / ${String(r.limit ?? '-').padStart(8)} ${r.why ? `(${r.why})` : ''}`);
    if (report.budgetCheck.some((r) => r.status === 'FAIL')) process.exit(1);
}
