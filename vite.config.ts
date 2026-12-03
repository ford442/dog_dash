import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Guards the packaged WASM: the AssemblyScript binary must be present, and a
 * research C++ binary left in public/build/ stays out of the artifact unless
 * VITE_CPP_WASM=true asked for it.
 */
function releaseWasm(): Plugin {
    let outDir = 'dist';
    let keepCpp = false;
    return {
        name: 'release-wasm',
        apply: 'build',
        configResolved(config) {
            outDir = path.resolve(config.root, config.build.outDir);
            keepCpp = config.env.VITE_CPP_WASM === 'true';
        },
        closeBundle() {
            if (!fs.existsSync(path.join(outDir, 'build/optimized.wasm'))) {
                throw new Error('build/optimized.wasm is missing from the artifact; run npm run build');
            }
            if (!keepCpp) fs.rmSync(path.join(outDir, 'build/game_cpp.wasm'), { force: true });
        },
    };
}

export default defineConfig({
    root: '.',
    // Relative base so dynamic-import preloads resolve via import.meta.url
    // (absolute /assets/* 404s when the build is served from a subpath).
    base: './',
    publicDir: 'public',
    plugins: [releaseWasm()],
    build: {
        target: 'es2022',
        rollupOptions: {
            output: {
                manualChunks(id) {
                    const normalized = id.replace(/\\/g, '/');

                    if (normalized.includes('node_modules/three')) {
                        return 'three';
                    }

                    if (normalized.includes('/src/audio_system/')) {
                        return 'audio';
                    }

                    // Post-title meta UI (dynamically imported). Keep bestiary_data eager.
                    if (
                        normalized.includes('/src/hub_screen') ||
                        normalized.includes('/src/main/hub_integration') ||
                        normalized.includes('/src/crafting_system') ||
                        (normalized.includes('/src/bestiary') && !normalized.includes('bestiary_data'))
                    ) {
                        return 'meta-ui';
                    }

                    if (normalized.includes('/src/journey_map')) {
                        return 'journey-map';
                    }

                    // Victory implementation only — victory_state enum stays in entry.
                    if (
                        normalized.includes('/src/victory_system/') &&
                        !normalized.includes('/victory_state')
                    ) {
                        return 'victory';
                    }

                    // Tutorial implementation — persistence helpers stay in entry.
                    if (
                        normalized.includes('/src/tutorial_system/') &&
                        !normalized.includes('/persistence')
                    ) {
                        return 'tutorial';
                    }

                    return undefined;
                }
            }
        }
    }
});
