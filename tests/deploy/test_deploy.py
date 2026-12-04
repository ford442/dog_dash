"""Deploy helper tests: no network, no third-party packages."""

import contextlib
import hashlib
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import deploy  # noqa: E402


class FakeStorage:
    """Mimics the storage manager's /zip route, including its same-size skip."""

    def __init__(self):
        self.files = {}

    def post(self, url, files, data, headers, timeout):
        forced = data.get('force', '').lower() in ('1', 'true', 'yes')
        folder = data['target_folder']
        uploaded, skipped = [], []
        with zipfile.ZipFile(io.BytesIO(files['archive'][1])) as zf:
            for name in zf.namelist():
                content = zf.read(name)
                key = (data['target_site'], f'{folder}/{name}')
                if not forced and len(self.files.get(key, b'')) == len(content) and key in self.files:
                    skipped.append(name)
                    continue
                self.files[key] = content
                uploaded.append(name)
        body = {
            'target_site': data['target_site'], 'target_prefix': folder,
            'uploaded': len(uploaded), 'skipped': len(skipped), 'failed': [],
        }
        return type('Response', (), {'status_code': 200, 'json': lambda self: body, 'text': ''})()


def write_artifact(root: Path, files: dict, dirty: bool = False) -> None:
    for name, content in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(content)
    manifest = {
        'commit': 'a' * 40, 'dirty': dirty,
        'files': {n: {'size': len(c), 'sha256': hashlib.sha256(c).hexdigest()} for n, c in files.items()},
    }
    (root / 'version.json').write_text(json.dumps(manifest))


class DeployTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dist = Path(self.tmp.name)

    def test_same_size_different_content_is_replaced(self):
        server = FakeStorage()
        key = ('test', 'dog-dash/build/optimized.wasm')
        for payload in (b'AAAA', b'BBBB'):
            write_artifact(self.dist, {'index.html': b'<html>', 'build/optimized.wasm': payload})
            deploy.upload(self.dist, 'test', 'dog-dash', 'token', post=server.post)
            self.assertEqual(server.files[key], payload)

    def test_server_skip_is_reported_as_failure(self):
        server = FakeStorage()
        write_artifact(self.dist, {'index.html': b'<html>'})
        deploy.upload(self.dist, 'test', 'dog-dash', 'token', post=server.post)

        def ignores_force(url, files, data, headers, timeout):
            return server.post(url, files, {**data, 'force': ''}, headers, timeout)

        with self.assertRaisesRegex(deploy.DeployError, 'skipped'):
            deploy.upload(self.dist, 'test', 'dog-dash', 'token', post=ignores_force)

    def test_target_site_and_folder_reach_the_server(self):
        server = FakeStorage()
        write_artifact(self.dist, {'index.html': b'<html>'})
        deploy.upload(self.dist, 'go', 'dog-dash/rc', 'token', post=server.post)
        self.assertIn(('go', 'dog-dash/rc/index.html'), server.files)

    def test_entry_page_uploads_last_with_host_alias(self):
        write_artifact(self.dist, {'index.html': b'<html>', 'rocket.glb': b'glb', 'assets/a.js': b'js'})
        entries = deploy.artifact_entries(self.dist)
        names = [name for name, _ in entries]
        self.assertEqual(names, ['assets/a.js', 'rocket.glb', 'version.json', 'index.html', '1ink.1ink'])
        alias = dict(entries)['1ink.1ink']
        self.assertTrue(alias.startswith(b'\xff\xfe'), 'host serves the alias as UTF-16')
        self.assertEqual(alias.decode('utf-16'), '<html>')

    def test_modified_or_dirty_artifact_is_refused(self):
        write_artifact(self.dist, {'index.html': b'<html>'}, dirty=True)
        with self.assertRaisesRegex(deploy.DeployError, 'dirty'):
            deploy.check_artifact(self.dist, allow_dirty=False)
        (self.dist / 'index.html').write_bytes(b'<HTML>')
        with self.assertRaisesRegex(deploy.DeployError, 'changed since'):
            deploy.check_artifact(self.dist, allow_dirty=True)

    def test_target_is_explicit_and_production_needs_confirmation(self):
        saved = deploy.os.environ.pop('DEPLOY_TARGET', None)
        if saved is not None:
            self.addCleanup(deploy.os.environ.__setitem__, 'DEPLOY_TARGET', saved)
        for argv in ([], ['--target', 'go'], ['--target', 'prod']):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                deploy.parse_args(argv)
        self.assertEqual(deploy.parse_args(['--target', 'go', '--production']).target, 'go')


if __name__ == '__main__':
    unittest.main()
