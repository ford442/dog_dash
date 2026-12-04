#!/usr/bin/env node
// Removes previous AssemblyScript outputs before `asc` runs, so a failed or
// partial compile can never leave an older binary for Vite to package.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

for (const file of [
    'build/optimized.wasm',
    'build/optimized.wasm.map',
    'build/optimized.wat',
    'public/build/optimized.wasm',
    'public/build/optimized.wasm.map',
]) {
    fs.rmSync(path.join(root, file), { force: true });
}
