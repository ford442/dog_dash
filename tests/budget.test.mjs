import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluate, htmlRoots, kb2, measure, staticImports } from '../scripts/check-bundle-budget.mjs';

const budget = JSON.parse(fs.readFileSync(new URL('../.github/perf-budget.json', import.meta.url), 'utf8'));

test('kb2 rounds half-up on exact bytes like the Vite reporter', () => {
    assert.equal(kb2(214755), 214.76);
    assert.equal(kb2(331702), 331.7);
});

test('staticImports finds minified and plain static imports but not import()', () => {
    const code = 'import{a as b}from"./three-X.js";import"./side-Y.js";const m=()=>import("./lazy-Z.js");import {c} from \'./plain-W.js\';';
    assert.deepEqual(staticImports(code).sort(), ['./plain-W.js', './side-Y.js', './three-X.js']);
});

test('htmlRoots reads the entry script and modulepreloads', () => {
    const html = '<script type="module" crossorigin src="./assets/index-A.js"></script><link rel="modulepreload" crossorigin href="./assets/three-B.js">';
    assert.deepEqual(htmlRoots(html), { entry: './assets/index-A.js', preloads: ['./assets/three-B.js'] });
});

function fakeDist(files) {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-'));
    for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dist, rel)), { recursive: true });
        fs.writeFileSync(path.join(dist, rel), body);
    }
    return dist;
}

const baseFiles = {
    'index.html': '<script type="module" src="./assets/index-A.js"></script><link rel="modulepreload" href="./assets/three-B.js">',
    'assets/index-A.js': 'import{x}from"./three-B.js";console.log(x);',
    'assets/three-B.js': 'export const x=1;',
    'assets/optimized-H.wasm': 'w',
    'assets/rocket-H.glb': 'g',
};

test('a clean artifact passes the checked-in budget', () => {
    const m = measure(fakeDist(baseFiles));
    assert.deepEqual(evaluate(m, budget), []);
    assert.equal(m.initialJsRequests, 2);
});

test('a lazy chunk dragged into the static graph is reported (the manualChunks regression)', () => {
    const m = measure(fakeDist({
        ...baseFiles,
        'assets/index-A.js': 'import{x}from"./three-B.js";import{h}from"./meta-ui-C.js";',
        'assets/meta-ui-C.js': 'export const h=1;',
    }));
    const problems = evaluate(m, budget);
    assert.ok(problems.some((p) => p.includes('meta-ui-C.js')), problems.join('\n'));
});

test('an oversized entry, an unversioned wasm and a missing hashed glb all fail', () => {
    // Incompressible filler: gzip cannot hide it, so the entry really is over budget.
    const big = randomBytes(1_800_000).toString('base64');
    const dir = fakeDist({ ...baseFiles, 'assets/index-A.js': `import"./three-B.js";/*${big}*/` });
    fs.mkdirSync(path.join(dir, 'build'));
    fs.writeFileSync(path.join(dir, 'build/optimized.wasm'), 'w');
    fs.rmSync(path.join(dir, 'assets/rocket-H.glb'));
    const problems = evaluate(measure(dir), budget).join('\n');
    assert.match(problems, /entry gzip/);
    assert.match(problems, /unversioned build\/optimized\.wasm/);
    assert.match(problems, /rocket-\*\.glb: expected exactly 1/);
});
