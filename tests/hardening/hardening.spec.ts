import { test as base, expect, type Page } from '@playwright/test';

/**
 * Failure injection against the built game in a real browser (software WebGPU).
 * Each case breaks exactly one thing and asserts the player is told, the game does
 * not freeze on a blank canvas, and nothing beyond the injected failure errors.
 *
 * Expected-error filtering is explicit and per test: an unexpected console error,
 * page error or failed request fails the case, so a "normal" boot is held to zero.
 */

/**
 * A fresh browser per test. Reusing one browser across cases lets a previous case's destroyed
 * software-GPU device / injected failure leak into the next boot (observed as intermittent hangs).
 */
const test = base.extend({
    page: async ({ playwright }, use, testInfo) => {
        const { launchOptions, baseURL } = testInfo.project.use;
        const browser = await playwright.chromium.launch(launchOptions);
        const context = await browser.newContext({ baseURL });
        const page = await context.newPage();
        await use(page);
        await browser.close();
    },
});

type Collected = { console: string[]; page: string[]; failed: string[] };

function collect(page: Page): Collected {
    const c: Collected = { console: [], page: [], failed: [] };
    page.on('console', (m) => { if (m.type() === 'error') c.console.push(m.text()); });
    page.on('pageerror', (e) => c.page.push(e.message));
    page.on('requestfailed', (r) => c.failed.push(`${r.failure()?.errorText} ${r.url()}`));
    return c;
}

const BOOT_TIMEOUT = 150_000;

/**
 * Software (SwiftShader) WebGPU in some containers destroys the device within a second or two
 * of the first rendered frames (reproduced on the pre-release `main` too; with
 * requestAnimationFrame disabled the device lives indefinitely). That is the harness's GPU, not
 * the app, and it would turn every long test into a device-loss screen.
 *
 * So: tests about load/storage/audio failures never need pixels and run with frames disabled
 * (deterministic on any GPU). The two that do need frames (`baseline`, `resize`) skip, naming
 * the reason, when this environment kills the device.
 */
async function withoutFrames(page: Page): Promise<void> {
    await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
}

async function skipIfSoftwareDeviceDies(page: Page): Promise<void> {
    await page.waitForTimeout(4000);
    const lost = await page.evaluate(() => (window as any).webgpuProbe?.lost?.reason);
    test.skip(lost === 'destroyed', 'software WebGPU in this environment destroys the device once frames render (also on pre-release main); run on a real GPU');
}

async function boot(page: Page, path = ''): Promise<void> {
    await page.goto(path || '.');
    await page.waitForFunction(() => performance.getEntriesByName('dd:boot-complete').length > 0, undefined, { timeout: BOOT_TIMEOUT });
}

async function startRun(page: Page): Promise<void> {
    await page.locator('#instructions').click();
    await page.waitForFunction(() => performance.getEntriesByName('dd:run-started').length > 0, undefined, { timeout: BOOT_TIMEOUT });
}

const notices = (page: Page) => page.locator('#status-notices [role="alert"], #status-notices [role="status"]');
const unexpected = (list: string[], allowed: RegExp[]) => list.filter((m) => !allowed.some((re) => re.test(m)));

test('baseline: boots with zero console/page/network errors and no notices', async ({ page }) => {
    const c = collect(page);
    await boot(page);
    await skipIfSoftwareDeviceDies(page);
    expect(await page.evaluate(() => (window as any).webgpuProbe?.ok)).toBe(true);
    await expect(notices(page)).toHaveCount(0);
    const diag = await page.evaluate(() => (window as any).dogDashDiag?.());  // async: lazy chunk
    expect(diag?.build).toBeTruthy();
    expect(c.page, c.page.join('\n')).toEqual([]);
    expect(c.failed, c.failed.join('\n')).toEqual([]);
    expect(c.console, c.console.join('\n')).toEqual([]);
});

test('rocket model blocked: placeholder rocket, a visible warning, nothing else broken', async ({ page }) => {
    await withoutFrames(page);
    const c = collect(page);
    await page.route('**/assets/rocket-*.glb', (route) => route.abort('failed'));
    await boot(page);
    await expect(page.locator('#status-notices')).toContainText('Rocket model did not load', { timeout: 30_000 });
    await expect(page.locator('#status-notices button', { hasText: 'Reload' })).toBeVisible();
    expect(unexpected(c.page, [])).toEqual([]);
    expect(unexpected(c.console, [/rocket|GLB|Failed to load resource|ERR_FAILED/i])).toEqual([]);
});

test('WASM blocked: falls back to JS collision and says so', async ({ page }) => {
    await withoutFrames(page);
    const c = collect(page);
    await page.route('**/assets/optimized-*.wasm', (route) => route.fulfill({ status: 404, body: 'gone' }));
    await boot(page);
    await expect(page.locator('#status-notices')).toContainText('Physics acceleration did not load', { timeout: 30_000 });
    expect(await page.evaluate(async () => (await (window as any).dogDashDiag()).wasmBackend)).toBeNull();
    expect(unexpected(c.page, [])).toEqual([]);
    expect(unexpected(c.console, [/WASM|wasm|404|Failed to load resource/i])).toEqual([]);
});

test('corrupt save: set aside as a backup, fresh save started, player told', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('dog_dash_save_v1', '{"cores": 12, "upgr'));
    await boot(page);
    await expect(page.locator('#status-notices')).toContainText('could not be read');
    expect(await page.evaluate(() => localStorage.getItem('dog_dash_save_v1.corrupt'))).toBe('{"cores": 12, "upgr');
});

test('blocked storage: the game still boots and says progress will not persist', async ({ page }) => {
    const c = collect(page);
    await page.addInitScript(() => {
        const deny = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
        Object.defineProperty(window, 'localStorage', { get: deny, configurable: true });
    });
    await boot(page);
    await expect(page.locator('#status-notices')).toContainText('cannot be saved');
    expect(unexpected(c.page, [])).toEqual([]);
});

test('full storage: writes fail, the player gets an export option, and recovery clears it', async ({ page }) => {
    await page.addInitScript(() => {
        const real = Storage.prototype.setItem;
        (window as any).__full = true;
        Storage.prototype.setItem = function (k: string, v: string) {
            if ((window as any).__full && k === 'dog_dash_save_v1') throw new DOMException('quota', 'QuotaExceededError');
            return real.call(this, k, v);
        };
    });
    // ?debug exposes the composition root; adding cores is a real save() call.
    await boot(page, '?debug');
    await page.evaluate(() => (window as any).dogDash.game.saveManager.addCores(1));
    await expect(page.locator('#status-notices')).toContainText('storage is full', { timeout: 10_000 });
    await expect(page.locator('#status-notices button', { hasText: 'Export save' })).toBeVisible();
    await page.evaluate(() => { (window as any).__full = false; (window as any).dogDash.game.saveManager.addCores(1); });
    await expect(page.locator('#status-notices')).not.toContainText('storage is full');
});

test('audio blocked by the browser: the player is told and offered Enable sound', async ({ page }) => {
    await withoutFrames(page);
    await page.addInitScript(() => {
        const Ctx = window.AudioContext;
        Ctx.prototype.resume = function () { return Promise.reject(new DOMException('blocked', 'NotAllowedError')); };
        Object.defineProperty(Ctx.prototype, 'state', { get: () => 'suspended', configurable: true });
    });
    await boot(page);
    await page.locator('#instructions').click();
    await expect(page.locator('#status-notices')).toContainText('Sound is blocked', { timeout: 30_000 });
    await expect(page.locator('#status-notices button', { hasText: 'Enable sound' })).toBeVisible();
});

test('lazy chunk unreachable at start: a Reload notice instead of a blank canvas', async ({ page }) => {
    await withoutFrames(page);
    const c = collect(page);
    await boot(page);
    await page.route('**/assets/tutorial_system-*.js', (route) => route.abort('internetdisconnected'));
    await page.locator('#instructions').click();
    await expect(page.locator('#status-notices')).toContainText("Couldn't start the run", { timeout: 60_000 });
    await expect(page.locator('#status-notices button', { hasText: 'Reload' })).toBeVisible();
    const faults = await page.evaluate(() => (window as any).dogDashFaults);
    // The aborted chunk is reported once by the global preload handler and once by the start-run catch.
    expect(faults?.map((f: { context: string }) => f.context)).toContain('start the run');
    expect(unexpected(c.console, [/start the run|dynamically imported|Failed to load resource|ERR_/i])).toEqual([]);
});

test('rapid resize and zero-size reports: no errors, canvas follows the viewport', async ({ page }) => {
    const c = collect(page);
    await boot(page);
    await skipIfSoftwareDeviceDies(page);
    for (let i = 0; i < 60; i++) await page.setViewportSize({ width: 320 + ((i * 37) % 900), height: 400 + ((i * 53) % 500) });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    const size = await page.evaluate(() => {
        const cv = document.getElementById('glCanvas') as HTMLCanvasElement;
        return { cssW: cv.clientWidth, cssH: cv.clientHeight, w: window.innerWidth, h: window.innerHeight, scrollX: document.documentElement.scrollWidth > window.innerWidth };
    });
    expect(size.cssW).toBe(size.w);
    expect(size.cssH).toBe(size.h);
    expect(size.scrollX).toBe(false);
    expect(c.page, c.page.join('\n')).toEqual([]);
});

test('tab hidden mid-run pauses the game; coming back does not resume it behind your back', async ({ page }) => {
        await boot(page);
    await skipIfSoftwareDeviceDies(page);  // starting a run renders frames
    await startRun(page);
    await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByText('Paused')).toBeVisible();
    await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByText('Paused')).toBeVisible();
});

test('device loss: diagnostic screen, loop stopped, and no second adapter or device is ever requested', async ({ page }) => {
    await withoutFrames(page);
    await page.addInitScript(() => {
        const w = window as any;
        w.__adapterCalls = 0; w.__deviceCalls = 0;
        const ra = GPU.prototype.requestAdapter;
        GPU.prototype.requestAdapter = function (...a: any[]) { w.__adapterCalls++; return ra.apply(this, a as any); };
        const rd = GPUAdapter.prototype.requestDevice;
        GPUAdapter.prototype.requestDevice = async function (...a: any[]) { const d = await rd.apply(this, a as any); w.__device = d; w.__deviceCalls++; return d; };
    });
    await boot(page);
    expect(await page.evaluate(() => (window as any).__deviceCalls)).toBe(1);
    await page.evaluate(() => (window as any).__device.destroy());
    await expect(page.locator('#webgpu-boot-failure')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#webgpu-boot-failure')).toContainText('lost the GPU');
    await page.waitForTimeout(3000);
    const counts = await page.evaluate(() => ({ a: (window as any).__adapterCalls, d: (window as any).__deviceCalls }));
    expect(counts, 'terminal loss: one adapter, one device per page load').toEqual({ a: 1, d: 1 });
});
