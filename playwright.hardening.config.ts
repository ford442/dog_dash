import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

/**
 * Failure-injection suite (npm run test:hardening). Needs a browser that can boot the
 * game, so it enables SwiftShader's software WebGPU like the GPU-parity config.
 * That makes it a *functional* check of error handling: it says nothing about speed.
 *
 *   npm run build && npm run test:hardening              # against `vite preview` on :4174
 *   HARDENING_URL=https://host/dog-dash/preview/abc/ npm run test:hardening   # a deployed build
 */
const ARGS = [
    '--enable-unsafe-webgpu',
    '--use-webgpu-adapter=swiftshader',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
];

const chromePath = [
    process.env.PLAYWRIGHT_CHROME_PATH,
    '/usr/local/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/opt/google/chrome/google-chrome',
].filter((value): value is string => Boolean(value)).find((candidate) => fs.existsSync(candidate));

const remote = process.env.HARDENING_URL;

export default defineConfig({
    testDir: './tests/hardening',
    timeout: 240_000,
    retries: 0,
    workers: 1,
    use: {
        baseURL: remote ?? 'http://127.0.0.1:4174/',
        ...(chromePath
            ? { browserName: 'chromium' as const, launchOptions: { executablePath: chromePath, args: ARGS } }
            : { channel: 'chrome' as const, launchOptions: { args: ARGS } }),
    },
    webServer: remote
        ? undefined
        : {
            command: 'npm run preview -- --host 127.0.0.1 --port 4174',
            url: 'http://127.0.0.1:4174/',
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
        },
});
