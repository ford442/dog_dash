#!/usr/bin/env python3
"""
Deploy the production build via the Contabo storage manager API.

Usage:
  1. npm run release:validate          # builds dist/ and dist/version.json
  2. export DEPLOY_TOKEN="..."         # required, see docs/DEPLOY.md
  3. python3 deploy.py --target test --preview

Every deploy uploads the complete artifact with the server's force flag. Both
this script and the storage manager used to skip files whose size matched the
remote copy, which left changed same-length files stale.

Requirements:
  pip install requests
"""

import argparse
import hashlib
import io
import json
import os
import re
import shlex
import sys
import zipfile
from pathlib import Path
from typing import List, Optional

PROJECT_NAME: str = os.environ.get('DEPLOY_PROJECT_NAME', 'dog-dash')
BUILD_DIR: str = os.environ.get('DEPLOY_BUILD_DIR', 'dist')
CONTABO_BASE_URL: str = os.environ.get('DEPLOY_CONTABO_URL', 'https://storage.noahcohn.com')

# Public web root for each storage-manager target_site. `prod` has no confirmed URL.
SITE_URLS = {
    'test': 'https://test.1ink.us',
    'go': 'https://go.1ink.us',
    'prod': None,
}

# Directory-index name the web host prefers over index.html (docs/DEPLOY.md).
# The host serves it as `charset=utf-16`, so it must be re-encoded, not copied.
HOST_INDEX_ALIAS = '1ink.1ink'

# The storage manager silently strips other characters from path components.
SAFE_COMPONENT = re.compile(r'^[A-Za-z0-9._-]+$')


class DeployError(Exception):
    pass


def check_artifact(build_path: Path, allow_dirty: bool) -> dict:
    """Require that dist/ is exactly what version.json describes."""
    manifest_path = build_path / 'version.json'
    if not manifest_path.is_file():
        raise DeployError(f'{manifest_path} is missing; run `npm run build` first.')
    manifest = json.loads(manifest_path.read_text())

    actual = {
        f.relative_to(build_path).as_posix(): hashlib.sha256(f.read_bytes()).hexdigest()
        for f in build_path.rglob('*') if f.is_file() and f != manifest_path
    }
    expected = {rel: info['sha256'] for rel, info in manifest['files'].items()}
    if actual != expected:
        changed = sorted(k for k in actual.keys() | expected.keys() if actual.get(k) != expected.get(k))
        raise DeployError(f'{build_path} changed since it was built: {", ".join(changed[:5])}')

    if manifest.get('dirty') and not allow_dirty:
        raise DeployError('Artifact was built from a dirty tree. Commit and rebuild, or pass --allow-dirty.')
    return manifest


def host_alias_bytes(index_html: bytes) -> bytes:
    """index.html as UTF-16 little-endian with a byte-order mark."""
    return b'\xff\xfe' + index_html.decode('utf-8').encode('utf-16-le')


def artifact_entries(build_path: Path) -> List[tuple]:
    """(archive name, content) pairs, in upload order.

    The server writes entries in archive order, so everything the entry page
    references lands first and the entry page itself lands last.
    """
    files = {f.relative_to(build_path).as_posix(): f for f in build_path.rglob('*') if f.is_file()}
    if 'index.html' not in files:
        raise DeployError(f'{build_path}/index.html is missing.')
    for name in files:
        if not all(SAFE_COMPONENT.match(part) for part in name.split('/')):
            raise DeployError(f'Unsafe file name for the storage manager: {name!r}')

    last = ('version.json', 'index.html')
    names = [name for name in sorted(files) if name not in last]
    names += [name for name in last if name in files]
    ordered = [(name, files[name].read_bytes()) for name in names]
    ordered.append((HOST_INDEX_ALIAS, host_alias_bytes(files['index.html'].read_bytes())))
    return ordered


def build_zip(entries: List[tuple]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for name, content in entries:
            zf.writestr(name, content)
    return buf.getvalue()


def upload(build_path: Path, target: str, folder: str, token: str, post=None) -> dict:
    """Upload the whole artifact and require the server to confirm every file."""
    if post is None:
        import requests
        post = requests.post

    entries = artifact_entries(build_path)
    response = post(
        f'{CONTABO_BASE_URL.rstrip("/")}/api/deploy/{PROJECT_NAME}/zip',
        files={'archive': ('build.zip', build_zip(entries), 'application/zip')},
        data={'target_folder': folder, 'target_site': target, 'force': '1'},
        headers={'X-Deploy-Token': token},
        timeout=600,
    )
    if response.status_code != 200:
        raise DeployError(f'Upload failed: HTTP {response.status_code}: {response.text[:400]}')

    result = response.json()
    problems = []
    if result.get('failed'):
        problems.append(f'failed: {result["failed"]}')
    if result.get('target_site') != target:
        problems.append(f'server used target_site={result.get("target_site")!r}')
    if result.get('target_prefix') != folder:
        problems.append(f'server used target_prefix={result.get("target_prefix")!r}')
    if result.get('skipped'):
        problems.append(f'server skipped {result["skipped"]} file(s)')
    if result.get('uploaded') != len(entries):
        problems.append(f'server uploaded {result.get("uploaded")} of {len(entries)}')
    if problems:
        raise DeployError('Upload incomplete: ' + '; '.join(problems))
    return result


def public_url(target: str, folder: str) -> Optional[str]:
    root = SITE_URLS[target]
    return f'{root}/{folder}/' if root else None


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Deploy dist/ through the storage manager.')
    parser.add_argument('--target', choices=sorted(SITE_URLS), default=os.environ.get('DEPLOY_TARGET') or None,
                        help='target site (or DEPLOY_TARGET); there is no default')
    where = parser.add_mutually_exclusive_group()
    where.add_argument('--folder', help='remote folder (default: DEPLOY_FOLDER or the project name)')
    where.add_argument('--preview', action='store_true',
                       help='use <project>/preview/<short sha>, leaving the main folder untouched')
    parser.add_argument('--production', action='store_true', help='required for --target go or prod')
    parser.add_argument('--allow-dirty', action='store_true', help='deploy a build from uncommitted source')
    parser.add_argument('--dry-run', action='store_true', help='show what would be uploaded, then stop')
    args = parser.parse_args(argv)
    if args.target not in SITE_URLS:
        parser.error('choose a target with --target test|go|prod (or DEPLOY_TARGET)')
    if args.target != 'test' and not args.production:
        parser.error(f'--target {args.target} is a production site; add --production to confirm')
    return args


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    build_path = Path(BUILD_DIR)
    try:
        manifest = check_artifact(build_path, args.allow_dirty)
        if args.preview:
            if not manifest.get('commit'):
                raise DeployError('--preview needs a git commit in version.json.')
            folder = f'{PROJECT_NAME}/preview/{manifest["commit"][:12]}'
        else:
            folder = (args.folder or os.environ.get('DEPLOY_FOLDER') or PROJECT_NAME).strip('/')

        entries = artifact_entries(build_path)
        url = public_url(args.target, folder)
        print(f'commit : {manifest.get("commit")}{" (dirty)" if manifest.get("dirty") else ""}')
        print(f'target : {args.target}:{folder}')
        print(f'url    : {url or "(no known public URL for this target)"}')
        print(f'files  : {len(entries)} (complete artifact, forced)')
        if args.dry_run:
            return 0

        token = os.environ.get('DEPLOY_TOKEN')
        if not token:
            raise DeployError('DEPLOY_TOKEN is required. See docs/DEPLOY.md.')
        result = upload(build_path, args.target, folder, token)
    except DeployError as error:
        print(f'ERROR: {error}', file=sys.stderr)
        return 1

    print(f'uploaded {result["uploaded"]} files. Upload success is not verification; now run:')
    if url:
        command = f'  npm run verify:deploy -- --url {url} --dist {shlex.quote(str(build_path))}'
        print(command + (' --allow-dirty' if args.allow_dirty else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
