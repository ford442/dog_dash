/**
 * Dog Dash / Space Dash — thin entry point.
 * All game logic lives under ./main/ and shared modules (create_game_systems, game_runtime / GameContext, etc.).
 * See docs/GAME_CONTEXT.md for the composition-root pattern.
 */
import { bootstrap } from './main/bootstrap';
import { installBuildWatch } from './build_identity';
import { showError } from './game_config';
import { installGlobalFaultHandlers } from './runtime_faults';

if (new URLSearchParams(window.location.search).has('gallery')) {
    // Asset review page (hazards, enemies, bosses on turntables). Lazy chunk:
    // the game never loads it. See docs/HAZARD_ART.md.
    void import('./asset_gallery')
        .then((m) => m.startAssetGallery())
        .catch((error) => console.error('[gallery] fatal:', error));
} else {
    installGlobalFaultHandlers();
    installBuildWatch();
    void bootstrap().catch((error) => {
        // bootstrap() already renders the WebGPU boot-failure screen; anything
        // reaching here is an unexpected startup fault. Without a screen the
        // player would be left on the title page that never starts.
        console.error('[bootstrap] fatal:', error);
        if (!document.getElementById('startup-error') && !document.getElementById('webgpu-boot-failure')) {
            showError(
                'Space Dash could not start',
                error instanceof Error && error.message ? error.message : 'An unexpected error stopped startup.'
            );
        }
    });
}
