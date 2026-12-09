import { strict as assert } from 'node:assert';
import { test, beforeEach, afterEach } from 'node:test';
import { readFile } from 'node:fs/promises';

import { classifyFault, reportAsyncFault, getRecentFaults, resetFaultsForTest } from '../../src/runtime_faults.ts';
import { getActiveNotices, resetNoticesForTest, showNotice, dismissNotice } from '../../src/status_notice.ts';
import { compareBuildIds, checkLiveBuild } from '../../src/build_identity.ts';
import { createLifecycleController, type LifecycleDeps } from '../../src/main/lifecycle.ts';
import { computeViewport, createResizeScheduler } from '../../src/main/viewport.ts';
import { loadWasm, getLastWasmFailure } from '../../src/wasm_loader.ts';

const g = globalThis as Record<string, unknown>;
const realFetch = globalThis.fetch;
const realError = console.error;
const hadWindow = 'window' in g;

beforeEach(() => {
    resetNoticesForTest();
    resetFaultsForTest();
    console.error = () => {};
});
afterEach(() => {
    console.error = realError;
    globalThis.fetch = realFetch;
    if (!hadWindow) delete g.window;
});

// ── notices ────────────────────────────────────────────────────────────────

test('a notice replaces another with the same id instead of stacking', () => {
    showNotice({ id: 'x', kind: 'warning', title: 'one', message: 'm' });
    showNotice({ id: 'x', kind: 'error', title: 'two', message: 'm', actions: [{ label: 'Go', onClick() {} }] });
    const notices = getActiveNotices();
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.title, 'two');
    assert.deepEqual(notices[0]!.actionLabels, ['Go']);
    dismissNotice('x');
    assert.deepEqual(getActiveNotices(), []);
});

// ── fault classification ───────────────────────────────────────────────────

test('classifyFault recognises chunk, network and storage failures', () => {
    const cases: Array<[unknown, string]> = [
        [new TypeError('Failed to fetch dynamically imported module: https://x/assets/a-1.js'), 'stale-build'],
        [new TypeError('error loading dynamically imported module'), 'stale-build'],
        [new TypeError('Importing a module script failed.'), 'stale-build'],
        [new TypeError('Failed to fetch'), 'network'],
        [new Error('HTTP 404 fetching https://x/y.wasm'), 'network'],
        [Object.assign(new Error('full'), { name: 'QuotaExceededError' }), 'storage'],
        [new RangeError('Invalid array length'), 'unknown'],
        [undefined, 'unknown'],
    ];
    for (const [error, expected] of cases) assert.equal(classifyFault(error), expected, String(error));
});

test('reportAsyncFault records the fault, raises one Reload notice and de-duplicates a burst', () => {
    const err = new TypeError('Failed to fetch dynamically imported module: https://x/a.js');
    assert.equal(reportAsyncFault('load the next chapter', err, 1000), 'stale-build');
    reportAsyncFault('load the next chapter', err, 1500); // 60 retries a second must not stack banners
    assert.equal(getRecentFaults().length, 2, 'both are recorded');
    const notices = getActiveNotices().filter((n) => n.id === 'load-fault');
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.title, /load the next chapter/);
    assert.deepEqual(notices[0]!.actionLabels, ['Reload']);
    reportAsyncFault('load the next chapter', err, 1000 + 5000);
    assert.equal(getActiveNotices().filter((n) => n.id === 'load-fault').length, 1, 'still one notice after the window');
});

// ── build identity ─────────────────────────────────────────────────────────

test('compareBuildIds: same, different, dev and missing', () => {
    assert.deepEqual(compareBuildIds('aaa', 'aaa'), { state: 'current', liveId: 'aaa' });
    assert.deepEqual(compareBuildIds('aaa', 'bbb'), { state: 'stale', liveId: 'bbb' });
    assert.equal(compareBuildIds('dev', 'bbb').state, 'current', 'a dev build never claims to be stale');
    assert.equal(compareBuildIds('aaa', null).state, 'unknown');
});

test('checkLiveBuild asks past every cache and survives network failure', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fake = (body: unknown, status = 200) => (async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;

    const stale = await checkLiveBuild(fake({ commit: 'new' }), 'https://h/dog-dash/', 'old');
    assert.deepEqual(stale, { state: 'stale', liveId: 'new' });
    assert.match(calls[0]!.url, /^https:\/\/h\/dog-dash\/version\.json\?t=\d+$/);
    assert.equal(calls[0]!.init?.cache, 'no-store');

    assert.equal((await checkLiveBuild(fake({ commit: 'old' }), 'https://h/', 'old')).state, 'current');
    assert.equal((await checkLiveBuild(fake({}, 404), 'https://h/', 'old')).state, 'unknown');
    const offline = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    assert.equal((await checkLiveBuild(offline, 'https://h/', 'old')).state, 'unknown');
});

// ── lifecycle ──────────────────────────────────────────────────────────────

function lifecycleHarness(overrides: Partial<LifecycleDeps> = {}) {
    const log: string[] = [];
    let paused = false;
    const deps: LifecycleDeps = {
        isRunActive: () => true,
        isPaused: () => paused,
        setPaused: (p) => { paused = p; log.push(`paused=${p}`); },
        showPauseMenu: () => log.push('menu'),
        resetHeldKeys: () => log.push('keys'),
        suspendAudio: () => log.push('audio-off'),
        resumeAudio: () => log.push('audio-on'),
        isDeviceLost: () => false,
        ...overrides,
    };
    return { controller: createLifecycleController(deps), log, setPaused: (p: boolean) => { paused = p; } };
}

test('hiding the tab releases keys, pauses a live run and silences audio', () => {
    const { controller, log } = lifecycleHarness();
    controller.onHidden();
    assert.deepEqual(log, ['keys', 'paused=true', 'menu', 'audio-off']);
});

test('hiding does not stack a pause menu on a paused game or a run that is not live', () => {
    const paused = lifecycleHarness();
    paused.setPaused(true);
    paused.controller.onHidden();
    assert.deepEqual(paused.log, ['keys', 'audio-off']);

    const title = lifecycleHarness({ isRunActive: () => false });
    title.controller.onHidden();
    assert.deepEqual(title.log, ['keys', 'audio-off']);
});

test('returning restores audio, but never behind the device-lost screen', () => {
    const ok = lifecycleHarness();
    ok.controller.onVisible();
    assert.deepEqual(ok.log, ['keys', 'audio-on']);
    const lost = lifecycleHarness({ isDeviceLost: () => true });
    lost.controller.onVisible();
    assert.deepEqual(lost.log, ['keys']);
});

test('window blur releases held keys', () => {
    const { controller, log } = lifecycleHarness();
    controller.onBlur();
    assert.deepEqual(log, ['keys']);
});

// ── viewport ───────────────────────────────────────────────────────────────

test('computeViewport rejects the 0x0 sizes browsers report mid-rotation', () => {
    assert.equal(computeViewport(0, 0), null);
    assert.equal(computeViewport(390, 0), null);
    assert.equal(computeViewport(Number.NaN, 800), null);
    assert.deepEqual(computeViewport(844, 390), { width: 844, height: 390, aspect: 844 / 390 });
});

test('a burst of resize events applies once per frame, and again for the next burst', () => {
    let applied = 0;
    const frames: Array<() => void> = [];
    const onResize = createResizeScheduler(() => { applied += 1; }, (cb) => frames.push(cb));
    for (let i = 0; i < 40; i++) onResize();
    assert.equal(frames.length, 1, 'one frame scheduled');
    frames.shift()!();
    assert.equal(applied, 1);
    onResize();
    frames.shift()!();
    assert.equal(applied, 2);
});

// ── wasm failure reporting ─────────────────────────────────────────────────

test('wasm: a 404 is reported as a fetch failure, garbage as instantiate, success clears it', async () => {
    g.window = {};
    const warn = console.warn;
    console.warn = () => {};
    try {
        globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
        assert.equal(await loadWasm(), null, 'JS fallback: loadWasm resolves null instead of throwing');
        assert.equal(getLastWasmFailure()?.kind, 'fetch');
        assert.match(getLastWasmFailure()!.message, /HTTP 404/);

        globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
        await loadWasm();
        assert.equal(getLastWasmFailure()?.kind, 'fetch');

        globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3, 4]))) as typeof fetch;
        await loadWasm();
        assert.equal(getLastWasmFailure()?.kind, 'instantiate');

        const bytes = await readFile(new URL('../../public/build/optimized.wasm', import.meta.url));
        globalThis.fetch = (async () => new Response(bytes)) as typeof fetch;
        assert.ok(await loadWasm());
        assert.equal(getLastWasmFailure(), null);
    } finally {
        console.warn = warn;
    }
});
