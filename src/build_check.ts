/**
 * build_check.ts
 * The stale-build comparison and notice behind `installBuildWatch` (build_identity.ts).
 * Kept out of the entry chunk: it only runs for a tab that was hidden for minutes.
 */

import { BUILD_ID } from './build_identity';
import { showNotice } from './status_notice';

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
