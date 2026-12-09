/**
 * status_notice.ts
 * Small, persistent, non-blocking notices for faults the player can act on
 * (a chunk that would not download, a save that could not be written, sound the
 * browser has blocked, a newer build on the server).
 *
 * The fatal screens in `boot_failure.ts` stay the answer for a dead renderer;
 * everything else that used to end in a `console.warn` goes through here so a
 * failure is visible instead of a frozen canvas. One notice per `id`: showing
 * the same id again replaces it, so a retry loop cannot stack a pile of banners.
 *
 * Safe under `node --test` (no DOM): the notice is still recorded and
 * `getActiveNotices()` reports it, which is what the unit tests assert on.
 */

export type NoticeKind = 'info' | 'warning' | 'error';

export interface NoticeAction {
    label: string;
    onClick: () => void;
}

export interface NoticeOptions {
    /** Stable key. Re-showing the same id replaces the notice. */
    id: string;
    kind: NoticeKind;
    title: string;
    message: string;
    actions?: NoticeAction[];
    /** Show a dismiss button. Default true. */
    dismissible?: boolean;
    /** Remove the notice by itself after this many ms (info/warning only). */
    autoDismissMs?: number;
}

export interface ActiveNotice {
    id: string;
    kind: NoticeKind;
    title: string;
    message: string;
    actionLabels: string[];
}

const CONTAINER_ID = 'status-notices';
const active = new Map<string, ActiveNotice>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const elements = new Map<string, HTMLElement>();

const KIND_COLOR: Record<NoticeKind, string> = {
    info: '#4cc9f0',
    warning: '#ffb703',
    error: '#e94560'
};

function hasDom(): boolean {
    return typeof document !== 'undefined' && !!document.body;
}

function container(): HTMLElement | null {
    if (!hasDom()) return null;
    let el = document.getElementById(CONTAINER_ID);
    if (!el) {
        el = document.createElement('div');
        el.id = CONTAINER_ID;
        // Below the fatal boot screen (99999) and above the HUD. pointer-events
        // stay off on the strip so it never blocks the canvas; the cards opt in.
        el.style.cssText = `
            position: fixed;
            top: max(12px, env(safe-area-inset-top));
            left: 50%;
            transform: translateX(-50%);
            z-index: 99990;
            display: flex;
            flex-direction: column;
            gap: 8px;
            width: min(560px, calc(100vw - 24px));
            pointer-events: none;
            font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
        `;
        document.body.appendChild(el);
    }
    return el;
}

function button(label: string, primary: boolean): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    // 44px minimum height: primary touch target size from the visual audit.
    b.style.cssText = `
        min-height: 44px;
        min-width: 44px;
        padding: 0 16px;
        border: 1px solid rgba(255,255,255,0.25);
        border-radius: 8px;
        background: ${primary ? '#e94560' : 'rgba(255,255,255,0.08)'};
        color: #fff;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
    `;
    return b;
}

export function dismissNotice(id: string): void {
    const timer = timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(id);
    active.delete(id);
    elements.get(id)?.remove();
    elements.delete(id);
}

export function showNotice(options: NoticeOptions): void {
    dismissNotice(options.id);
    active.set(options.id, {
        id: options.id,
        kind: options.kind,
        title: options.title,
        message: options.message,
        actionLabels: (options.actions ?? []).map((a) => a.label)
    });

    const host = container();
    if (!host) return;

    const card = document.createElement('div');
    card.dataset.noticeId = options.id;
    card.setAttribute('role', options.kind === 'error' ? 'alert' : 'status');
    card.style.cssText = `
        pointer-events: auto;
        box-sizing: border-box;
        padding: 12px 14px;
        background: rgba(20,20,34,0.96);
        color: #f4f4ff;
        border: 1px solid rgba(255,255,255,0.14);
        border-left: 4px solid ${KIND_COLOR[options.kind]};
        border-radius: 10px;
        box-shadow: 0 10px 34px rgba(0,0,0,0.5);
        font-size: 14px;
        line-height: 1.45;
    `;

    const title = document.createElement('div');
    title.textContent = options.title;
    title.style.cssText = 'font-weight: 700; margin-bottom: 2px;';
    const body = document.createElement('div');
    body.textContent = options.message;
    body.style.cssText = 'color: #c9c9e0; overflow-wrap: anywhere;';
    card.append(title, body);

    const actions = options.actions ?? [];
    const dismissible = options.dismissible !== false;
    if (actions.length > 0 || dismissible) {
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px;';
        actions.forEach((action, i) => {
            const b = button(action.label, i === 0);
            b.addEventListener('click', () => action.onClick());
            row.appendChild(b);
        });
        if (dismissible) {
            const b = button('Dismiss', false);
            b.addEventListener('click', () => dismissNotice(options.id));
            row.appendChild(b);
        }
        card.appendChild(row);
    }

    host.appendChild(card);
    elements.set(options.id, card);

    if (options.autoDismissMs && options.kind !== 'error') {
        timers.set(options.id, setTimeout(() => dismissNotice(options.id), options.autoDismissMs));
    }
}

/** Notices currently up, oldest first. */
export function getActiveNotices(): ActiveNotice[] {
    return [...active.values()];
}

/** Test helper: forget every notice without touching the DOM. */
export function resetNoticesForTest(): void {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    active.clear();
    elements.clear();
}
