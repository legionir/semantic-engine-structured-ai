"""Run the native pack check on an isolated throwaway checkout."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
PACK = Path('ci/agent-os-native-owner-pack.py')
SOURCE = Path('local/owner-files')


@unittest.skipUnless(sys.platform == 'linux', 'The standalone preview is Linux-only.')
class NativeArchive(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory(prefix='native-pack-fixture-')
        self.addCleanup(fixture.cleanup)
        parent = Path(fixture.name)
        self.checkout = parent / 'checked source café'
        self.output = parent / 'output'
        self.output.mkdir(mode=0o700)
        script = self.checkout / PACK
        script.parent.mkdir(parents=True)
        shutil.copy2(ROOT / PACK, script)
        shutil.copytree(ROOT / SOURCE, self.checkout / SOURCE, ignore=shutil.ignore_patterns('__pycache__'))
        self.git('init', '-q')
        self.commit()

    def git(self, *arguments):
        return subprocess.run(['git', '-C', self.checkout, *arguments], check=True, capture_output=True, timeout=10)

    def commit(self):
        self.git('add', '.')
        self.git('-c', 'user.name=Local fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Synthetic native fixture')

    def build(self, target, *options):
        return subprocess.run([sys.executable, '-B', self.checkout / PACK, *options, target], cwd=self.checkout, text=True, capture_output=True, timeout=20)

    def test_exact_bytes_and_modes_are_reproducible_without_replacement(self):
        first = self.output / 'first.tar.gz'
        second = self.output / 'second.tar.gz'
        result = self.build(first)
        self.assertEqual(result.returncode, 0, result.stderr)
        second_result = self.build(second)
        self.assertEqual(second_result.returncode, 0, second_result.stderr)
        self.assertEqual(json.loads(result.stdout), json.loads(second_result.stdout))
        self.assertEqual(first.read_bytes(), second.read_bytes())
        self.assertEqual(first.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(result.stdout)['sha256'], hashlib.sha256(first.read_bytes()).hexdigest())
        with tarfile.open(first) as archive:
            members = archive.getmembers()
            self.assertEqual(len(members), 12)
            self.assertTrue(members[0].isdir())
            for member in members[1:]:
                relative = SOURCE / Path(member.name).name
                source = self.checkout / relative
                git_mode = self.git('ls-tree', 'HEAD', '--', relative).stdout.split(maxsplit=1)[0]
                self.assertTrue(member.isfile())
                self.assertEqual(member.mode, int(git_mode, 8) & 0o777)
                self.assertEqual(archive.extractfile(member).read(), source.read_bytes())
        refused = self.build(first)
        self.assertNotEqual(refused.returncode, 0)
        self.assertEqual(first.read_bytes(), second.read_bytes())
        self.assertEqual(sorted(item.name for item in self.output.iterdir()), ['first.tar.gz', 'second.tar.gz'])

    def test_verify_only_checks_exact_bytes_without_extracting_or_overwriting(self):
        original = self.output / 'generated.tar.gz'
        self.assertEqual(self.build(original).returncode, 0)
        before = original.read_bytes()
        check = self.build(original, '--verify')
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertIs(json.loads(check.stdout)['verified'], True)
        altered = self.output / 'altered.tar.gz'
        altered.write_bytes(before[:-1] + bytes([before[-1] ^ 1]))
        self.assertNotEqual(self.build(altered, '--verify').returncode, 0)
        alias = self.output / 'alias.tar.gz'
        alias.symlink_to(original.name)
        self.assertNotEqual(self.build(alias, '--verify').returncode, 0)
        self.assertEqual(original.read_bytes(), before)
        self.assertEqual(sorted(item.name for item in self.output.iterdir()), ['alias.tar.gz', 'altered.tar.gz', 'generated.tar.gz'])

    def test_refuses_dirty_or_unexpected_source_and_untrusted_output(self):
        target = self.output / 'should-not-exist.tar.gz'
        dirty = self.checkout / 'loose-test.txt'
        dirty.write_text('synthetic', encoding='utf8')
        self.assertIn('clean Linux checkout', self.build(target).stderr)
        dirty.unlink()
        os.chmod(self.output, 0o777)
        self.assertIn('trusted output folder', self.build(target).stderr)
        os.chmod(self.output, 0o700)
        source = self.checkout / SOURCE / 'window.py'
        source.unlink()
        source.symlink_to('register.py')
        self.commit()
        self.assertIn('Unexpected native source entry or mode', self.build(target).stderr)
        self.assertFalse(target.exists())


if __name__ == '__main__':
    unittest.main()
