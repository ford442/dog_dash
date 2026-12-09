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
- **Caching policy.** The host sets `max-age=600` on HTML and `max-age=172800` on everything else and
  does not send `immutable`; we cannot change that from the repository. The build therefore makes the
  policy safe instead of relying on headers:
  - Every chunk, the WASM and the rocket model are **content-hashed** (`assets/index-<hash>.js`,
    `assets/optimized-<hash>.wasm`, `assets/rocket-<hash>.glb`). A changed file is a new URL, so the
    two-day cache can never serve the wrong bytes under an existing name.
  - Only `index.html`, `version.json` and the `1ink.1ink` alias are mutable. `verify:deploy` fails if
    `index.html`'s `cache-control` allows reuse for more than 10 minutes (measured on the host: `max-age=600`),
    reports `version.json` (measured: `max-age=172800`) as an advisory because the app and the script only
    ever read it with `?t=` and `no-store`, and fails if an unversioned
    `build/optimized.wasm` or `rocket.glb` is in the artifact.
  - **`deploy.py` never deletes**, so every hashed file of every earlier release stays on the host.
    That is what keeps an open tab, a cached `index.html`, and a rollback working (next section).
  - `optimized.wasm.map` is the one deliberately unversioned asset; it moved to
    `assets/optimized.wasm.map` beside the hashed binary. It is only fetched by developer tools.
- **Directory index:** the host prefers `1ink.1ink` over `index.html` and serves it as
  `text/html; charset=utf-16`. `deploy.py` uploads `index.html` re-encoded as UTF-16 LE
  with a byte-order mark under that name. A missing alias leaves an old page at the folder
  URL; a UTF-8 copy renders as garbage and loads nothing.

## Release consistency: old tabs, cached HTML, rollback

What can mix releases, and why it cannot now:

| Situation | What the browser does | Why it stays consistent |
|-----------|----------------------|-------------------------|
| Tab opened before a deploy, still open after | Lazily requests chunks named in its own (old) entry | Old hashed chunks are never deleted, so they still exist and match the old entry |
| Returning visitor, `index.html` served from cache (10 min) after a deploy | Old HTML -> old entry -> old chunks, old `optimized-<old hash>.wasm`, old `rocket-<old hash>.glb` | Every dependency is addressed by content hash; none is overwritten in place |
| Same, **before** this change | Old HTML -> old entry -> `./build/optimized.wasm` = the **new** binary (cached two days or just replaced) | Was a real mix: unversioned names. Fixed by hashing |
| Long-lived tab resumed after > 2 min hidden | `src/build_identity.ts` fetches `version.json?t=...` (`no-store`) and compares the commit with the one baked into the entry | A mismatch shows a **Reload** notice (info, dismissible); it never reloads under the player |
| A lazy chunk fails (offline, host cleaned the folder) | `vite:preloadError` / failed `import()` | `runtime_faults.ts` raises a persistent notice with **Reload**; saved progress is kept |
| Rollback | Re-deploy the previous commit's `dist/` (or its preview folder's files) | Its hashed files are still on the host; `deploy.py` re-uploads the older `index.html` + `1ink.1ink` last. Run `verify:deploy` against it |

The upload is not atomic: hashed files go first and `index.html` last, so a visitor mid-deploy gets either
the complete old release or the complete new one, never a page whose files are missing. Per-commit
`--preview` folders are additionally immutable.

**Do not** delete old `assets/` files from the host to "tidy up" without first confirming no HTML a visitor
can still have cached refers to them (anything younger than the longest `max-age`, i.e. two days for
sub-resources and 10 minutes for HTML, plus any open tab).

`npm run test:hardening` (with `HARDENING_URL` pointing at a deployed build) injects the failures above in
a real browser; `scripts/verify-deploy.mjs` checks the policy on the live host.

## What ships

- `assets/optimized-<hash>.wasm` is AssemblyScript (built from `build/optimized.wasm`), regenerated on
  every build and not tracked in git. The C++ tree is research-only: `release:validate` fails if `VITE_CPP_WASM` is set,
  and Vite drops a local `game_cpp.wasm` from the artifact.
- `assets/optimized.wasm.map` ships **on purpose**, source contents included: the repository
  is public and the map is only fetched by developer tools. No JS source maps are emitted.

## Artifact baseline and build warnings

Measured from the Release 4/5 build (`gzip -9`; initial-load numbers are the ones `npm run check:budget`
enforces, byte-exact as Vite prints them). "Before" is the 2026-12-02 build:

| Part | Before | After |
|------|-------:|------:|
| All files | 118 files, 4.16 MB raw / 1.76 MB gzip | 121 files, 3.86 MB raw / 1.44 MB gzip (`rocket.jpg` and `concept.jpg` no longer ship) |
| All JS | 112 chunks, 2,716 kB raw / 816 kB gzip | 116 chunks, 2,722 kB raw / 818 kB gzip |
| Initial-load JS (entry + static imports) | 599.07 kB gzip in **7** requests | **563.14 kB** gzip in **3** requests |
| entry chunk | 176.57 kB gzip | 214.96 kB gzip (absorbs code the old `manualChunks` rules had split into eagerly-loaded chunks; see PERFORMANCE_BUDGETS.md for the reviewed exception) |
| `three` chunk | 331.70 kB gzip | 331.70 kB gzip |
| `rocket-<hash>.glb` | 701 kB raw (`/rocket.glb`, unversioned) | 701 kB raw, content-hashed |
| `optimized-<hash>.wasm` | 12 kB raw (`/build/optimized.wasm`, unversioned) | 12 kB raw, content-hashed |
| `assets/optimized.wasm.map` | 402 kB raw | 402 kB raw (developer-tools only) |

| Warning | Disposition |
|---------|-------------|
| Chunks over 500 kB (`three`, entry) | Open and deliberately not hidden: the limit is not raised. `three` is the engine; the entry is gameplay-only code that can still be split by measured work (docs/PERFORMANCE_BUDGETS.md, "Not done"). |
| `dream_portal_update.ts` imported both statically and dynamically | Expected and left visible. `env_manifest.ts` imports it dynamically so it loads under `node --test`; the game imports it statically, so it stays in the entry chunk. Splitting it saves no startup bytes and was not safe to change without measurement. No runtime effect. |
| Rollup cannot interpret annotations in `node_modules/zod` | Third-party comment; Rollup drops the comment. No effect on behavior. |

**Security:** Do not commit tokens, passwords, or host-specific usernames. Rotate any
credentials that were previously committed to git history.
