/**
 * diagnostics.ts
 * `window.dogDashDiag()` (installed by diagnostics_install.ts, resolves to this module's
 * snapshot) — one on-demand, read-only snapshot of the numbers a
 * performance or leak investigation needs: GPU resource counts, decoration
 * budget occupancy, scene size, pixel ratio and the faults/notices raised.
 *
 * Nothing runs per frame; the cost is paid only when the function is called
 * (by scripts/perf-capture.mjs, the soak, or a person in the console). It is
 * available in production builds on purpose: the budgets in
 * .github/perf-budget.json are only meaningful if they can be measured on the
 * deployed artifact.
 */

import { BUILD_ID } from './build_identity';
import { decorationBudget } from './decoration_budget';
import { playerState } from './game_config';
import { game } from './game_runtime';
import { renderer } from './scene_context';
import { getGpuResourceLiveCounts } from './gpu_resources';
import { getRecentFaults } from './runtime_faults';
import { getActiveNotices } from './status_notice';

export interface DiagnosticsSnapshot {
    build: string;
    wasmBackend: string | null;
    level: number | null;
    playerX: number | null;
    playerHealth: number;
    pixelRatio: number;
    ratioIndex: number;
    objectDensityMultiplier: number;
    sceneObjects: number;
    gpu: {
        geometriesLive: number;
        materialsLive: number;
        texturesDisposed: number;
        rendererGeometries: number | null;
        rendererTextures: number | null;
        drawCalls: number | null;
        triangles: number | null;
    };
    decorations: Array<{ id: string; category: string; active: number; max: number }>;
    /** Decoration budgets whose live count exceeds their cap. Must stay empty. */
    decorationsOverCap: string[];
    notices: string[];
    faults: number;
}

function countSceneObjects(): number {
    let n = 0;
    game.scene?.traverse(() => { n++; });
    return n;
}

export function collectDiagnostics(): DiagnosticsSnapshot {
    const live = getGpuResourceLiveCounts();
    const info = (renderer as unknown as {
        info?: { memory?: { geometries?: number; textures?: number }; render?: { drawCalls?: number; calls?: number; triangles?: number } };
    } | undefined)?.info;
    const decorations = decorationBudget.getSnapshot().map((d) => ({
        id: d.id, category: d.category, active: d.currentActive, max: d.maxActive,
    }));
    return {
        build: BUILD_ID,
        wasmBackend: game.wasmBackend ?? null,
        level: game.levelManager?.currentLevel ?? null,
        playerX: game.player?.position.x ?? null,
        playerHealth: playerState.health,
        pixelRatio: game.currentPixelRatio,
        ratioIndex: game.currentRatioIndex,
        objectDensityMultiplier: game.objectDensityMultiplier,
        sceneObjects: countSceneObjects(),
        gpu: {
            geometriesLive: live.geometries,
            materialsLive: live.materials,
            texturesDisposed: live.texturesDisposed,
            rendererGeometries: info?.memory?.geometries ?? null,
            rendererTextures: info?.memory?.textures ?? null,
            drawCalls: info?.render?.drawCalls ?? info?.render?.calls ?? null,
            triangles: info?.render?.triangles ?? null,
        },
        decorations,
        decorationsOverCap: decorations.filter((d) => d.active > d.max).map((d) => d.id),
        notices: getActiveNotices().map((n) => n.id),
        faults: getRecentFaults().length,
    };
}

declare global {
    interface Window {
        /** Async: the collector is a lazy chunk, so a cold title screen does not pay for it. */
        dogDashDiag?: () => Promise<DiagnosticsSnapshot>;
    }
}
