#!/usr/bin/env node
// Writes dist/version.json: the source commit plus a SHA-256 for every file in
// the artifact. deploy.py and scripts/verify-deploy.mjs check against it.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve(process.argv[2] ?? 'dist');

function git(...args) {
    try {
        return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
        return null;
    }
}

const files = {};
for (const entry of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const rel = path.relative(dist, full).split(path.sep).join('/');
    if (rel === 'version.json') continue;
    const data = fs.readFileSync(full);
    files[rel] = { size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}

const status = git('status', '--porcelain');
const version = {
    commit: git('rev-parse', 'HEAD'),
    // Unknown counts as dirty: only a provably clean tree may claim its commit.
    dirty: status === null || status !== '',
    builtAt: new Date().toISOString(),
    node: process.versions.node,
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))),
};
fs.writeFileSync(path.join(dist, 'version.json'), `${JSON.stringify(version, null, 2)}\n`);
console.log(`version.json: ${version.commit?.slice(0, 12) ?? 'no-git'}${version.dirty ? ' (dirty)' : ''}, ${Object.keys(files).length} files`);
