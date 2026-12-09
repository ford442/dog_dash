/**
 * build_identity.ts
 * Lets a long-lived tab notice that the server now holds a different build.
 *
 * Hashed chunks stay on the host after a deploy (deploy.py never deletes), so an
 * old tab keeps working. What it cannot do is pick up new unversioned files, and
 * the hosting sends HTML with max-age=600, so a returning visitor can briefly
 * mix an old index.html with a new deploy. `version.json` is written by the build
 * with the commit; the entry chunk carries the same commit as `BUILD_ID`. When
 * they differ the player gets a Reload notice instead of a half-updated game.
 */

import { showNotice } from './status_notice';

declare const __BUILD_ID__: string | undefined;

/** Commit this bundle was built from, or "dev" under Vite dev / node tests. */
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' && __BUILD_ID__ ? __BUILD_ID__ : 'dev';

export type BuildCheck =
    | { state: 'current'; liveId: string }
    | { state: 'stale'; liveId: string }
    | { state: 'unknown'; reason: string };

/** Pure comparison, exported for tests. A "dev" build never claims to be stale. */
export function compareBuildIds(running: string, live: string | null | undefined): BuildCheck {
    if (!live) return { state: 'unknown', reason: 'live build id missing' };
    if (running === 'dev') return { state: 'current', liveId: live };
    return running === live ? { state: 'current', liveId: live } : { state: 'stale', liveId: live };
}

/**
 * Ask the server which commit it serves. The request bypasses every cache
 * (query + no-store) because the whole point is to see past a stale one.
 */
export async function checkLiveBuild(
    fetchImpl: typeof fetch = fetch,
    baseUrl: string = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/',
    running: string = BUILD_ID
): Promise<BuildCheck> {
    try {
        const url = new URL(`version.json?t=${Date.now()}`, baseUrl);
        const response = await fetchImpl(url.href, { cache: 'no-store' });
        if (!response.ok) return { state: 'unknown', reason: `HTTP ${response.status}` };
        const body = (await response.json()) as { commit?: unknown };
        return compareBuildIds(running, typeof body.commit === 'string' ? body.commit : null);
    } catch (error) {
        return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) };
    }
}

export function showNewBuildNotice(liveId: string): void {
    showNotice({
        id: 'new-build',
        kind: 'info',
        title: 'A newer version of Space Dash is available',
        message: `This tab is running ${BUILD_ID.slice(0, 7)}; the server now has ${liveId.slice(0, 7)}. `
            + 'Reload when you are between runs. Saved progress is kept.',
        actions: [{ label: 'Reload', onClick: () => window.location.reload() }],
        dismissible: true
    });
}

/** Minimum time a tab must have been hidden before the resume check runs. */
export const RESUME_CHECK_AFTER_MS = 2 * 60 * 1000;

/**
 * Checks for a newer build when a tab that was in the background comes back.
 * No polling: a foreground tab costs nothing, and a background one is exactly
 * the case that goes stale.
 */
export function installBuildWatch(): void {
    if (typeof document === 'undefined' || BUILD_ID === 'dev') return;
    let hiddenAt: number | null = null;
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            hiddenAt = Date.now();
            return;
        }
        const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
        hiddenAt = null;
        if (away < RESUME_CHECK_AFTER_MS) return;
        void checkLiveBuild().then((result) => {
            if (result.state === 'stale') showNewBuildNotice(result.liveId);
        });
    });
}
