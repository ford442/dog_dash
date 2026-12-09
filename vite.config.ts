import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Commit the bundle is built from; compared with dist/version.json at runtime (src/build_identity.ts). */
function buildCommit(): string {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return '';
    }
}

/**
 * Guards the packaged WASM. The AssemblyScript binary is referenced from
 * src/wasm_loader.ts with `new URL(..., import.meta.url)`, so Vite emits it as
 * `assets/optimized-<hash>.wasm`: a new binary gets a new URL and an old
 * index.html can never fetch it. The unversioned copy that `publicDir` also
 * writes is removed (a returning browser could otherwise keep it for the
 * host's two-day max-age), and the source map moves next to the hashed binary,
 * where the `sourceMappingURL` custom section inside the .wasm looks for it.
 * A research C++ binary left in public/build/ stays out of the artifact unless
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
            const assets = path.join(outDir, 'assets');
            const hashed = fs.existsSync(assets)
                ? fs.readdirSync(assets).filter((f) => /^optimized-[\w-]+\.wasm$/.test(f))
                : [];
            if (hashed.length !== 1) {
                throw new Error(
                    `expected exactly one content-hashed assets/optimized-*.wasm in the artifact, found ${hashed.length}; ` +
                    'run npm run build (src/wasm_loader.ts must reference the binary via new URL())'
                );
            }
            const unversioned = path.join(outDir, 'build/optimized.wasm');
            const map = path.join(outDir, 'build/optimized.wasm.map');
            if (fs.existsSync(map)) fs.renameSync(map, path.join(assets, 'optimized.wasm.map'));
            fs.rmSync(unversioned, { force: true });
            if (!keepCpp) fs.rmSync(path.join(outDir, 'build/game_cpp.wasm'), { force: true });
            const buildDir = path.join(outDir, 'build');
            if (fs.existsSync(buildDir) && fs.readdirSync(buildDir).length === 0) fs.rmdirSync(buildDir);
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
    define: {
        __BUILD_ID__: JSON.stringify(buildCommit()),
    },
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

                    return undefined;
                }
            }
        }
    }
});
