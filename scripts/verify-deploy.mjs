#!/usr/bin/env node
// Proves a deployed URL serves exactly the local artifact.
//
//   npm run verify:deploy -- --url https://host/path/ [--dist dist] [--allow-dirty]
//
// Checks every file in dist/version.json over HTTP (status, SHA-256, MIME type),
// the live commit, directory-index and trailing-slash handling, and prints the
// response headers that matter. Exits non-zero on any mismatch.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pageText } from './page-text.mjs';

const { values } = parseArgs({
    options: {
        url: { type: 'string' },
        dist: { type: 'string', default: 'dist' },
        'allow-dirty': { type: 'boolean', default: false },
        concurrency: { type: 'string', default: '4' },
        attempts: { type: 'string', default: '5' },
    },
});
if (!values.url) {
    console.error('usage: verify-deploy.mjs --url https://host/path/ [--dist dist]');
    process.exit(2);
}
const base = new URL(values.url.endsWith('/') ? values.url : `${values.url}/`);
if (base.protocol !== 'https:') {
    console.error('verify-deploy: HTTPS is required (WebGPU needs a secure context)');
    process.exit(2);
}
const local = JSON.parse(fs.readFileSync(path.join(values.dist, 'version.json'), 'utf8'));

const MIME = {
    '.html': /^text\/html\s*(;|$)/i,
    // The HTML standard's JavaScript MIME types; the host sends application/x-javascript.
    '.js': /^(text|application)\/(x-)?(javascript|ecmascript)\s*(;|$)/i,
    '.wasm': /^application\/wasm/,
    '.glb': /^model\/gltf-binary/,
    '.jpg': /^image\/jpeg/,
    '.json': /^application\/json/,
    '.css': /^text\/css/,
};
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const failures = [];
const fail = (message) => failures.push(message);

// The host resets connections and answers 503 under bursts. A *transient* failure (network error or
// 5xx) is retried with backoff and counted; a 404, a hash mismatch or a persistent 5xx still fails.
let transientRetries = 0;
async function get(url, options, attempts = Math.max(1, Number(values.attempts) || 5)) {
    for (let attempt = 1; ; attempt++) {
        try {
            // A stalled connection must count as a transient failure, not hang the whole run.
            const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
            const body = Buffer.from(await response.arrayBuffer());
            if (response.status < 500 || attempt >= attempts) return { response, body };
        } catch (error) {
            if (attempt >= attempts) throw new Error(`${url}: ${error.cause?.code ?? error.message} after ${attempts} attempts`);
        }
        transientRetries += 1;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
    }
}

const live = await get(new URL(`version.json?t=${Date.now()}`, base));
if (!live.response.ok) {
    fail(`version.json: HTTP ${live.response.status}`);
} else {
    const remote = JSON.parse(live.body.toString('utf8'));
    console.log(`live commit ${remote.commit} dirty=${remote.dirty} built ${remote.builtAt}`);
    if (remote.commit !== local.commit) fail(`commit mismatch: live ${remote.commit}, local ${local.commit}`);
    if (remote.dirty && !values['allow-dirty']) fail('live artifact was built from a dirty tree');
}

const entries = Object.entries(local.files);
const batch = Math.max(1, Number(values.concurrency) || 4);
let matched = 0;
for (let i = 0; i < entries.length; i += batch) {
    await Promise.all(entries.slice(i, i + batch).map(async ([rel, expected]) => {
        let result;
        try { result = await get(new URL(rel, base)); } catch (error) { return fail(`${rel}: ${error.message}`); }
        const { response, body } = result;
        if (response.status !== 200) return fail(`${rel}: HTTP ${response.status}`);
        if (sha256(body) !== expected.sha256) return fail(`${rel}: content differs from the local artifact`);
        const type = response.headers.get('content-type') ?? '';
        const wanted = MIME[path.extname(rel)];
        if (wanted && !wanted.test(type)) return fail(`${rel}: content-type ${type}`);
        matched += 1;
    }));
    if ((i / batch) % 10 === 0) console.error(`  ... ${Math.min(i + batch, entries.length)}/${entries.length} checked, ${transientRetries} transient retries, ${failures.length} failures`);
}
console.log(`${matched}/${entries.length} files match by SHA-256 and MIME type${transientRetries ? ` (${transientRetries} transient host errors retried)` : ''}`);

// The bare folder URL is what players type. Compare the text a browser would
// decode, not the bytes: a directory index may be served with another charset.
const index = fs.readFileSync(path.join(values.dist, 'index.html'), 'utf8');
const folder = await get(base);
if (folder.response.status !== 200) fail(`${base.href}: HTTP ${folder.response.status}`);
else if (pageText(folder.body, folder.response.headers.get('content-type')) !== index) {
    fail(`${base.href} does not decode to this build's index.html (${folder.response.headers.get('content-type')})`);
} else console.log(`${base.href} decodes to this build's index.html`);

const folderType = folder.response.headers.get('content-type') ?? '';
if (!MIME['.html'].test(folderType)) fail(`${base.href}: content-type ${folderType}`);

const bare = new URL(base.href.slice(0, -1));
const redirect = await get(bare, { redirect: 'manual' });
const location = redirect.response.headers.get('location');
if (![301, 302, 307, 308].includes(redirect.response.status) || new URL(location ?? '', bare).href !== base.href) {
    fail(`${bare.href}: expected a redirect to the trailing slash, got HTTP ${redirect.response.status} ${location ?? ''}`);
}

const HEADERS = [
    'content-type', 'content-encoding', 'cache-control', 'etag', 'last-modified', 'cross-origin-opener-policy',
    'cross-origin-embedder-policy', 'cross-origin-resource-policy', 'access-control-allow-origin',
    'content-security-policy', 'strict-transport-security',
];

// ── Release-consistency invariants (docs/DEPLOY.md "Caching") ─────────────────
// HTML must always revalidate or be short-lived, and the two files that used to
// be fetched by an unversioned name (the WASM and the rocket model) must carry a
// content hash, so an index.html from one release can never load another's binary.
const HASHED = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;
const hashedWasm = entries.filter(([rel]) => /^assets\/optimized-[\w-]+\.wasm$/.test(rel));
const hashedGlb = entries.filter(([rel]) => /^assets\/rocket-[\w-]+\.glb$/.test(rel));
if (hashedWasm.length !== 1) fail(`expected exactly one content-hashed assets/optimized-*.wasm, found ${hashedWasm.length}`);
if (hashedGlb.length !== 1) fail(`expected exactly one content-hashed assets/rocket-*.glb, found ${hashedGlb.length}`);
for (const unversioned of ['build/optimized.wasm', 'rocket.glb']) {
    if (local.files[unversioned]) fail(`${unversioned} ships under an unversioned name; it must be content-hashed`);
}

const maxAge = (cc) => /max-age=(\d+)/i.exec(cc ?? '')?.[1];
const revalidates = (cc) => /no-cache|no-store|must-revalidate/i.test(cc ?? '') || (maxAge(cc) !== undefined && Number(maxAge(cc)) <= 600);
const advisories = [];

const samples = [
    'index.html', 'version.json',
    entries.find(([rel]) => rel.endsWith('.js'))?.[0],
    hashedWasm[0]?.[0], hashedGlb[0]?.[0],
];
for (const rel of samples.filter(Boolean)) {
    const { response } = await get(new URL(rel, base));
    console.log(`\n${rel} -> HTTP ${response.status}`);
    for (const name of HEADERS) console.log(`  ${name}: ${response.headers.get(name) ?? '(not set)'}`);
    const cc = response.headers.get('cache-control');
    if (rel === 'index.html' && !revalidates(cc)) {
        fail(`${rel}: cache-control "${cc ?? '(not set)'}" lets a browser reuse it for more than 10 minutes; a stale page would mix releases`);
    }
    // The app and this script only ever read version.json with a cache-busting query (and no-store), so
    // a long max-age cannot mix releases; it only matters to a third party fetching the bare URL.
    if (rel === 'version.json' && !revalidates(cc)) {
        advisories.push(`version.json: cache-control "${cc ?? '(not set)'}"; harmless for the app (it always asks with ?t= and no-store), but a bare-URL reader could see an old commit`);
    }
    if (HASHED.test(rel) && !/immutable/i.test(cc ?? '')) {
        advisories.push(`${rel}: content-hashed but cache-control is "${cc ?? '(not set)'}" (not immutable; safe, just revalidated more often than needed)`);
    }
    if (/\.(js|wasm|html)$/.test(rel) && !response.headers.get('content-encoding') && local.files[rel]?.size > 4096) {
        advisories.push(`${rel}: served without content-encoding (host compression off for this type; ${(local.files[rel].size / 1000).toFixed(1)} kB raw)`);
    }
}
if (advisories.length) console.log(`\nadvisories (do not fail the check):\n  ${advisories.join('\n  ')}`);

if (failures.length) {
    console.error(`\nverify-deploy: ${failures.length} failure(s)\n  ${failures.join('\n  ')}`);
    process.exit(1);
}
console.log(`\nverify-deploy: OK ${base.href}`);
