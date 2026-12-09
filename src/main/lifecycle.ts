/**
 * lifecycle.ts
 * Tab background / resume handling.
 *
 * Browsers stop `requestAnimationFrame` in a hidden tab, so the sim already
 * freezes; what they do not do is release held keys (a `keyup` is never
 * delivered), pause the run for the player, or keep audio from playing to an
 * empty room. This does all three, and puts audio back when the tab returns.
 * It never touches the GPU device: a lost device stays lost (one device per
 * page load), and audio is not resumed behind the device-lost screen.
 */

export interface LifecycleDeps {
    /** A run has been seeded and the title screen is gone. */
    isRunActive(): boolean;
    isPaused(): boolean;
    setPaused(paused: boolean): void;
    /** Show the same pause menu Escape shows. */
    showPauseMenu(): void;
    resetHeldKeys(): void;
    suspendAudio(): void;
    resumeAudio(): void;
    isDeviceLost(): boolean;
}

export interface LifecycleController {
    onHidden(): void;
    onVisible(): void;
    onBlur(): void;
}

export function createLifecycleController(deps: LifecycleDeps): LifecycleController {
    return {
        onHidden() {
            deps.resetHeldKeys();
            // Pause a live run so coming back is a decision, not an ambush.
            // Skip when the player already paused (or a panel did).
            if (deps.isRunActive() && !deps.isPaused()) {
                deps.setPaused(true);
                deps.showPauseMenu();
            }
            deps.suspendAudio();
        },
        onVisible() {
            deps.resetHeldKeys();
            if (!deps.isDeviceLost()) deps.resumeAudio();
        },
        onBlur() {
            deps.resetHeldKeys();
        },
    };
}
