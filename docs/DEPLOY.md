# Deployment

No credentials live in the repository. Set secrets as environment variables.

## Hosts

| Role | `--target` | URL | State |
|------|------------|-----|-------|
| Preview (per commit) | `test --preview` | `https://test.1ink.us/dog-dash/preview/<short sha>/` | One immutable folder per commit |
| Staging / current test site | `test` | `https://test.1ink.us/dog-dash/` | The repository homepage link |
| Production (**proposed, not yet confirmed or deployed**) | `go --production` | `https://go.1ink.us/dog-dash/` | Empty |

`https://storage.noahcohn.com` is only the upload API; it serves no app files. The
API also accepts `target_site=prod`, which has no confirmed public URL.

## Toolchain

Node `>=24.14.1` and npm `>=10`, enforced by `engines` plus `engine-strict` in `.npmrc`.
This is the lowest version the release gate has been verified on, not a tooling limit
(Vite accepts 22.12).

**Open issue:** the committed chapter 4 replay drifted intermittently in CI on Node
22.12.0 and 24.0.0 (score 1313 instead of 1308 at step 6180), once in each of two full
runs. It did not drift in 128 repeats on 24.14.1. The cause is unknown; do not lower
the minimum without finding it. `deploy.py` needs Python 3 and `requests`.

## Release and deploy

From a clean checkout of the commit you intend to ship:

```bash
npm ci
npm run release:validate     # VITE_CPP_WASM guard, typecheck, check, deploy tests, fresh build
export DEPLOY_TOKEN="..."
python3 deploy.py --target test --preview
npm run verify:deploy -- --url https://test.1ink.us/dog-dash/preview/<short sha>/
```

A deploy is done when `verify:deploy` passes **and** the URL has been played in a
WebGPU browser. An upload-success message proves neither.

- `npm run build` writes `dist/version.json`: the commit, a `dirty` flag and a SHA-256
  per file. `deploy.py` refuses a `dist/` that no longer matches it, or that was built
  from a dirty tree (`--allow-dirty` overrides).
- `--target` has no default. `go` and `prod` also require `--production`.
- Every deploy uploads the **complete** artifact with `force=1`, and fails if the server
  reports a skipped or missing file. Size comparison is gone: both the old script and the
  server skipped changed files whose length was unchanged.
- Upload order is hashed chunks and assets first, `index.html` last. This is not atomic.
- Old hashed chunks are not deleted, so a cached `index.html` keeps working.
- `--dry-run` prints commit, target, URL and file count without uploading.

| Variable | Required | Description |
|----------|----------|-------------|
| `DEPLOY_TOKEN` | Yes | Storage manager API token |
| `DEPLOY_TARGET` | No | Alternative to `--target` |
| `DEPLOY_PROJECT_NAME` | No | Defaults to `dog-dash` |
| `DEPLOY_BUILD_DIR` | No | Defaults to `dist` |
| `DEPLOY_CONTABO_URL` | No | API base URL |
| `DEPLOY_FOLDER` | No | Alternative to `--folder` |

## Direct SFTP (`scripts/deploy.py`)

Fallback only. It uploads every file (no size skipping) and writes the `1ink.1ink`
alias (UTF-16), but it does not check `version.json` or order the upload, so run `verify:deploy`
afterwards. The target is whatever `DEPLOY_REMOTE_DIR` names. Requires `paramiko`.

| Variable | Required | Description |
|----------|----------|-------------|
| `DEPLOY_HOST` | Yes | SFTP/SSH hostname |
| `DEPLOY_USER` | Yes | SSH username |
| `DEPLOY_REMOTE_DIR` | Yes | Target directory on the server |
| `DEPLOY_PASSWORD` | One of | SSH password (prompted if omitted in a TTY) |
| `DEPLOY_SSH_KEY_PATH` | One of | Path to an RSA private key file |
| `DEPLOY_PORT` | No | Defaults to `22` |
| `DEPLOY_LOCAL_DIR` | No | Defaults to `dist` |

## Browser and hosting requirements

- **HTTPS (or localhost).** `navigator.gpu` exists only in a secure context.
- **WebGPU** (Chrome/Edge 113+ with a working adapter). No WebGL fallback.
- **WASM SIMD.** `optimized.wasm` is compiled with `--enable simd`; without it the game
  uses the JS collision fallback.
- **MIME types:** `.js` as JavaScript (module scripts are rejected otherwise; this host
  sends `application/x-javascript`, which browsers accept), `.wasm`
  as `application/wasm`, `.glb` as `model/gltf-binary`.
- **Relative paths.** Vite builds with `base: './'`, so any subfolder works, but the URL
  needs its trailing slash (the host redirects to add it).

### What the host sends (observed on `test.1ink.us`, 2026-12-02)

| Header | Value |
|--------|-------|
| `cross-origin-opener-policy` | `same-origin` |
| `cross-origin-embedder-policy` | `require-corp` |
| `cross-origin-resource-policy` | `cross-origin` |
| `access-control-allow-origin` | `*` |
| `cache-control` | HTML `max-age=600`; `.js`/`.wasm`/`.glb`/maps `max-age=172800` |
| `content-security-policy` | not set |

- **Isolation headers are not needed.** The shipping WASM is single-threaded and uses no
  `SharedArrayBuffer`. The host sends COOP/COEP anyway, so any cross-origin subresource
  must carry CORP or CORS headers.
- **CSP:** none is set. If one is added it needs `script-src 'self' 'wasm-unsafe-eval'`,
  inline styles (`index.html`), and `media-src`/`connect-src` for the video below.
- **CORS:** one external asset. `src/video_tumbling_star.ts` loads
  `https://test.1ink.us/dog-dash/dog_star.mp4`, which is not in the repository or in
  `dist/`. A build on any other host still depends on the test host for it.
- **Caching:** `optimized.wasm` and `rocket.glb` have no content hash in their names, so
  after an in-place update a returning browser may keep the old copy for two days. Preview
  folders are unaffected (new URL per commit). Resolve before production.
- **Directory index:** the host prefers `1ink.1ink` over `index.html` and serves it as
  `text/html; charset=utf-16`. `deploy.py` uploads `index.html` re-encoded as UTF-16 LE
  with a byte-order mark under that name. A missing alias leaves an old page at the folder
  URL; a UTF-8 copy renders as garbage and loads nothing.

## What ships

- `build/optimized.wasm` is AssemblyScript, regenerated on every build and not tracked in
  git. The C++ tree is research-only: `release:validate` fails if `VITE_CPP_WASM` is set,
  and Vite drops a local `game_cpp.wasm` from the artifact.
- `build/optimized.wasm.map` ships **on purpose**, source contents included: the repository
  is public and the map is only fetched by developer tools. No JS source maps are emitted.

## Artifact baseline and build warnings

Measured from the build of 2026-12-02 (`gzip -9`):

| Part | Raw | Gzip |
|------|----:|-----:|
| All 118 files | 4.16 MB | 1.76 MB |
| All JS (112 chunks) | 2,716 kB | 816 kB |
| `three` chunk | 1,188 kB | 331 kB |
| entry chunk | 623 kB | 176 kB |
| `rocket.glb` | 701 kB | 514 kB |
| `optimized.wasm.map` | 402 kB | 98 kB |
| `optimized.wasm` | 12 kB | 6 kB |
| `rocket.jpg`, `assets/concept.jpg` | 162 kB each | 162 kB each |

| Warning | Disposition |
|---------|-------------|
| Chunks over 500 kB (`three`, entry) | Open. Splitting is measured work for the performance step; the limit is deliberately not raised. |
| `dream_portal_update.ts` imported both statically and dynamically | Expected. `env_manifest.ts` imports it dynamically so it loads under `node --test`; the game imports it statically, so it stays in the entry chunk. No runtime effect. |
| Rollup cannot interpret annotations in `node_modules/zod` | Third-party comment; Rollup drops the comment. No effect on behavior. |

**Security:** Do not commit tokens, passwords, or host-specific usernames. Rotate any
credentials that were previously committed to git history.
