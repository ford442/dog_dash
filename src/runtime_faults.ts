/**
 * runtime_faults.ts
 * One place that turns an async failure into something the player can act on.
 *
 * Before this, a failed lazy chunk or model fetch ended as an unhandled
 * rejection or a `console.warn`, and the title overlay had already been hidden,
 * so the player saw a frozen canvas. `reportAsyncFault` classifies the error,
 * logs it once and raises a persistent notice with a Reload action. It never
 * touches the GPU device: reload is the only retry, matching the one-device-per-
 * page-load rule (docs/GPU_LIFETIME.md).
 */

import { showNotice } from './status_notice';

export type FaultClass = 'network' | 'stale-build' | 'storage' | 'unknown';

const NETWORK_PATTERN =
    /failed to fetch|networkerror|network error|load failed|err_internet_disconnected|err_connection|err_network|http (?:4\d\d|5\d\d) fetching/i;
const CHUNK_PATTERN =
    /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|chunkloaderror|unable to preload css/i;
const STORAGE_PATTERN = /quotaexceeded|quota_exceeded|storage|securityerror|the operation is insecure/i;

/** Pure: which kind of failure is this? Exported for tests. */
export function classifyFault(error: unknown): FaultClass {
    const text = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
    if (CHUNK_PATTERN.test(text)) return 'stale-build';
    if (NETWORK_PATTERN.test(text)) return 'network';
    if (STORAGE_PATTERN.test(text)) return 'storage';
    return 'unknown';
}

export interface FaultRecord {
    context: string;
    kind: FaultClass;
    message: string;
    at: number;
}

const MAX_RECORDS = 25;
const recent: FaultRecord[] = [];
const lastShown = new Map<string, number>();
/** Notices for the same context closer together than this are dropped. */
const DEDUPE_MS = 4000;

declare global {
    interface Window {
        /** Faults reported through reportAsyncFault, newest last. Read by tests and bug reports. */
        dogDashFaults?: FaultRecord[];
    }
}

function reload(): void {
    window.location.reload();
}

/**
 * Report a failed async step. `context` is a short phrase that completes
 * "Couldn't …", e.g. "start the run" or "open the Space Base".
 * Returns the classification so callers can branch (e.g. keep a retry button).
 */
export function reportAsyncFault(context: string, error: unknown, now: number = Date.now()): FaultClass {
    const kind = classifyFault(error);
    const message = error instanceof Error ? error.message : String(error);
    const record: FaultRecord = { context, kind, message, at: now };
    recent.push(record);
    if (recent.length > MAX_RECORDS) recent.shift();
    if (typeof window !== 'undefined') window.dogDashFaults = recent;

    const previous = lastShown.get(context);
    if (previous !== undefined && now - previous < DEDUPE_MS) return kind;
    lastShown.set(context, now);

    console.error(`[fault] ${context}: ${message}`);

    if (kind === 'stale-build') {
        showNotice({
            id: 'load-fault',
            kind: 'error',
            title: `Couldn't ${context}`,
            message: 'A piece of the game did not download. You are offline, or a newer version was published '
                + 'while this tab was open. Reload to get a consistent copy. Saved progress is kept; the current run is not.',
            actions: [{ label: 'Reload', onClick: reload }],
            dismissible: true
        });
    } else if (kind === 'network') {
        showNotice({
            id: 'load-fault',
            kind: 'error',
            title: `Couldn't ${context}`,
            message: 'The network request failed. Check your connection, then reload. Saved progress is kept.',
            actions: [{ label: 'Reload', onClick: reload }],
            dismissible: true
        });
    } else {
        showNotice({
            id: 'load-fault',
            kind: 'error',
            title: `Couldn't ${context}`,
            message: `${message || 'Unexpected error'}. Reload to try again; saved progress is kept.`,
            actions: [{ label: 'Reload', onClick: reload }],
            dismissible: true
        });
    }
    return kind;
}

/** Records the faults reported so far (copy). */
export function getRecentFaults(): FaultRecord[] {
    return [...recent];
}

export function resetFaultsForTest(): void {
    recent.length = 0;
    lastShown.clear();
}

/**
 * Last-resort handlers. Deliberately narrow: only failures that are always
 * actionable (a module/chunk that would not load) raise a notice on their own.
 * Anything else stays a console error, so a benign stray rejection never puts
 * a banner over a healthy game.
 */
export function installGlobalFaultHandlers(): void {
    if (typeof window === 'undefined') return;

    // Vite dispatches this when a dynamic import's preload fails. Not
    // preventDefault()ed on purpose: swallowing it would resolve the import()
    // with undefined and fail later, somewhere less legible.
    window.addEventListener('vite:preloadError', (event) => {
        const payload = (event as Event & { payload?: unknown }).payload;
        reportAsyncFault('load part of the game', payload ?? new Error('preload failed'));
    });

    window.addEventListener('unhandledrejection', (event) => {
        if (classifyFault(event.reason) === 'stale-build') {
            reportAsyncFault('load part of the game', event.reason);
        }
    });
}
