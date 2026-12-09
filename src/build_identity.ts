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

declare const __BUILD_ID__: string | undefined;

/** Commit this bundle was built from, or "dev" under Vite dev / node tests. */
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' && __BUILD_ID__ ? __BUILD_ID__ : 'dev';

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
        // Lazy: only a tab that sat hidden for minutes ever needs this, never the title screen.
        void import('./build_check').then(async ({ checkLiveBuild, showNewBuildNotice }) => {
            const result = await checkLiveBuild();
            if (result.state === 'stale') showNewBuildNotice(result.liveId);
        });
    });
}
