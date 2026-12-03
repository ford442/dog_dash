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

async function get(url, options) {
    const response = await fetch(url, options);
    return { response, body: Buffer.from(await response.arrayBuffer()) };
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
let matched = 0;
for (let i = 0; i < entries.length; i += 8) {
    await Promise.all(entries.slice(i, i + 8).map(async ([rel, expected]) => {
        const { response, body } = await get(new URL(rel, base));
        if (response.status !== 200) return fail(`${rel}: HTTP ${response.status}`);
        if (sha256(body) !== expected.sha256) return fail(`${rel}: content differs from the local artifact`);
        const type = response.headers.get('content-type') ?? '';
        const wanted = MIME[path.extname(rel)];
        if (wanted && !wanted.test(type)) return fail(`${rel}: content-type ${type}`);
        matched += 1;
    }));
}
console.log(`${matched}/${entries.length} files match by SHA-256 and MIME type`);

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
    'content-type', 'content-encoding', 'cache-control', 'cross-origin-opener-policy',
    'cross-origin-embedder-policy', 'cross-origin-resource-policy', 'access-control-allow-origin',
    'content-security-policy', 'strict-transport-security',
];
const samples = ['index.html', entries.find(([rel]) => rel.endsWith('.js'))?.[0], 'build/optimized.wasm', 'rocket.glb'];
for (const rel of samples.filter(Boolean)) {
    const { response } = await get(new URL(rel, base));
    console.log(`\n${rel} -> HTTP ${response.status}`);
    for (const name of HEADERS) console.log(`  ${name}: ${response.headers.get(name) ?? '(not set)'}`);
}

if (failures.length) {
    console.error(`\nverify-deploy: ${failures.length} failure(s)\n  ${failures.join('\n  ')}`);
    process.exit(1);
}
console.log(`\nverify-deploy: OK ${base.href}`);
