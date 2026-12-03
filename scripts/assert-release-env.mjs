#!/usr/bin/env node
// A release ships the AssemblyScript backend only: the research C++ flag must be
// unset, both in the shell and in any .env file Vite would read for a build.
import { loadEnv } from 'vite';

const value = loadEnv('production', process.cwd(), 'VITE_').VITE_CPP_WASM;
if (value) {
    console.error(`release: VITE_CPP_WASM is set (${JSON.stringify(value)}); unset it for release builds`);
    process.exit(1);
}
console.log('release: AssemblyScript backend (VITE_CPP_WASM unset)');
