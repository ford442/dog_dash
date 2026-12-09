import { renderer } from '../scene_context';
import { game } from '../game_runtime';
import { RESOLUTION_RATIOS } from './render_helpers';
import { computeViewport, createResizeScheduler } from './viewport';

function applyViewport(): void {
    const viewport = computeViewport(window.innerWidth, window.innerHeight);
    if (!viewport) return;
    // Browser zoom and moving between monitors change devicePixelRatio and also
    // fire `resize`; keep the dynamic-resolution ratio in step with it.
    if (game?.currentRatioIndex !== undefined) {
        const ratio = RESOLUTION_RATIOS[game.currentRatioIndex] ?? 1;
        game.currentPixelRatio = Math.min(2, window.devicePixelRatio * ratio);
        renderer.setPixelRatio(game.currentPixelRatio);
    }
    if (game?.camera) {
        game.camera.aspect = viewport.aspect;
        game.camera.updateProjectionMatrix();
    }
    renderer.setSize(viewport.width, viewport.height);
}

export function setupResizeHandler(): void {
    const scheduleApply = createResizeScheduler(applyViewport);
    window.addEventListener('resize', scheduleApply);
    // Rotation can fire only this on some browsers; `resize` follows, this is the backstop.
    window.addEventListener('orientationchange', scheduleApply);
}
