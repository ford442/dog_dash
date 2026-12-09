import { initializeStartup } from './startup';
import { setupInputBindings } from './input_bindings';
import { initRenderHelpers } from './render_helpers';
import { setupResizeHandler } from './resize';
import { startGameLoop, stopGameLoop } from './game_loop';
import { showBootFailure, showDeviceLost } from '../boot_failure';
import { WebGpuBootError } from '../renderer_mode';
import { onWebGpuDeviceLost } from '../webgpu_probe';
import { game } from '../game_runtime';
import { installDiagnostics } from '../diagnostics_install';
import { createLifecycleController } from './lifecycle';
import { isGamePaused, playerState, setIsGamePaused } from '../game_config';
import { resetHeldKeys } from '../ui_controls';
import { isWebGpuDeviceLost } from '../webgpu_probe';
import { restartRun } from './restart_run';

/**
 * Wire all subsystems and start the animation loop.
 *
 * Startup is async because the WebGPU boot probe is. If the probe fails we
 * show the blocking failure screen and stop — there is no WebGL fallback to
 * fall back to, by design (see docs/RENDERER_FALLBACK.md).
 */
export async function bootstrap(): Promise<void> {
    try {
        await initializeStartup();
    } catch (error) {
        if (error instanceof WebGpuBootError) {
            showBootFailure(error.probe);
            return;
        }
        throw error;
    }

    initRenderHelpers();
    setupInputBindings();
    setupResizeHandler();
    setupLifecycleHandlers();
    startGameLoop();
    watchForDeviceLoss();
    installDiagnostics();
    // User-timing marks read by scripts/perf-capture.mjs (time to title / playable).
    performance.mark('dd:boot-complete');

    console.log('🚀 Space Dash - Journey to the Moon!');
    console.log('Controls: SPACE to thrust up, A to dive down');
    console.log('Objective: Reach the moon while surviving asteroid impacts (3 lives)');
}

/** Hidden tab: release keys, pause a live run, silence audio. Visible again: give audio back. */
function setupLifecycleHandlers(): void {
    const lifecycle = createLifecycleController({
        // Not behind the game-over or victory screens: they have their own buttons.
        isRunActive: () => game.activeRunSeed !== null
            && playerState.health > 0
            && !(game.victorySystem?.isActive?.() ?? false),
        isPaused: () => isGamePaused,
        setPaused: setIsGamePaused,
        // Same menu and callbacks as Escape (input_bindings.ts).
        showPauseMenu: () => game.hudManager.showPauseMenu(() => { setIsGamePaused(false); }, restartRun),
        resetHeldKeys,
        suspendAudio: () => game.audioSystem?.suspend(),
        resumeAudio: () => { void game.audioSystem?.resume(); },
        isDeviceLost: isWebGpuDeviceLost
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') lifecycle.onHidden();
        else lifecycle.onVisible();
    });
    window.addEventListener('blur', () => lifecycle.onBlur());
}

/**
 * A device lost after boot freezes the sim, silences audio and shows the
 * diagnostic screen. It never re-probes: one adapter, one device per page
 * load (AGENTS.md). GPU chores detach themselves via their own subscription.
 */
function watchForDeviceLoss(): void {
    onWebGpuDeviceLost((_lost, result) => {
        stopGameLoop();
        try {
            game.audioSystem?.suspend();
        } catch {
            // Audio is best-effort; the diagnostic screen matters more.
        }
        showDeviceLost(result);
    });
}
