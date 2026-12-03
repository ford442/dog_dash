#!/usr/bin/env node
// Copies the freshly compiled AssemblyScript outputs into public/build/.
// A missing output is an error. The source map ships on purpose (docs/DEPLOY.md).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'build');
fs.mkdirSync(outDir, { recursive: true });

for (const name of ['optimized.wasm', 'optimized.wasm.map']) {
    const src = path.join(root, 'build', name);
    if (!fs.existsSync(src)) {
        console.error(`copy:wasm: build/${name} is missing; run npm run build:wasm`);
        process.exit(1);
    }
    fs.copyFileSync(src, path.join(outDir, name));
}
