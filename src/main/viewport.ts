/**
 * viewport.ts
 * Pure resize helpers (no renderer import), so they are unit-testable under node --test.
 */

export interface Viewport {
    width: number;
    height: number;
    aspect: number;
}

/**
 * The size to render at, or null when the window reports no usable size.
 * Mid-rotation and while a window is minimised/restored, browsers briefly
 * report 0x0; applying that gives the camera an infinite or NaN aspect and
 * asks the swap chain for a zero-sized texture.
 */
export function computeViewport(width: number, height: number): Viewport | null {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
    return { width, height, aspect: width / height };
}

/**
 * Runs `apply` at most once per animation frame however many resize events
 * arrive. Dragging a window edge fires dozens per frame, and each
 * `renderer.setSize` reconfigures the WebGPU canvas and reallocates its targets.
 */
export function createResizeScheduler(
    apply: () => void,
    schedule: (cb: () => void) => unknown = (cb) => requestAnimationFrame(cb),
): () => void {
    let pending = false;
    return () => {
        if (pending) return;
        pending = true;
        schedule(() => {
            pending = false;
            apply();
        });
    };
}
