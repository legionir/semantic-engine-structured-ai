"""Benign owner File Manager acceptance on disposable fixtures only."""
from codecs import BOM_UTF8, BOM_UTF16_BE, BOM_UTF16_LE, BOM_UTF32_BE
import hashlib
import os
from pathlib import Path
from contextlib import contextmanager
from threading import Event
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / 'local' / 'owner-files'
sys.dont_write_bytecode = True
sys.path.insert(0, str(APP))
import storage as s
from text_encoding import decode_text, encode_text


class StorageTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='owner-files-fixture-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.a = self.root / 'Documents α'
        self.b = self.root / 'Destination β'
        self.a.mkdir(mode=0o700)
        self.b.mkdir(mode=0o700)
        self.src = self.enterContext(s.folder(str(self.a)))
        self.dst = self.enterContext(s.folder(str(self.b)))

    def enterContext(self, context):  # Python 3.10 compatibility.
        result = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        return result

    def test_browse_search_and_truncated_preview(self):
        (self.a / 'Résumé').mkdir()
        (self.a / 'Résumé' / 'Meeting.txt').write_text('fixture notes\n', encoding='utf-8')
        (self.a / 'Long.txt').write_bytes(b'L' * 10_000)
        self.assertEqual(s.entries(self.src), (['Long.txt', 'Résumé'], False))
        self.assertEqual(s.entries(self.src), (['Long.txt', 'Résumé'], False))
        hits, partial = s.search(self.src, 'MEETING')
        self.assertFalse(partial)
        self.assertEqual([hit.path for hit in hits], ['Résumé/Meeting.txt'])
        with s.folder(str(self.a / 'Résumé')) as parent:
            s.check_search_hit(parent, hits[0])
            self.assertEqual(hits[0].folder_identity, s.node_id(os.fstat(parent)))
        self.assertEqual(s.read(self.src, 'Long.txt'), (b'L' * 8192, True))

    def test_listing_returns_sorted_names_and_reports_its_scan_boundary(self):
        (self.a / s.TRASH).mkdir()
        (self.a / (s.STAGE + 'fixture')).mkdir()
        for name in ('batch z.txt', 'batch a.txt', 'batch c.txt', 'batch B.txt'):
            (self.a / name).touch()
        expected = ['batch B.txt', 'batch a.txt', 'batch c.txt', 'batch z.txt']
        self.assertEqual(s.entries(self.src), (expected, False))
        partial, truncated = s.entries(self.src, maximum=3)
        self.assertTrue(truncated)
        self.assertLessEqual(len(partial), 3)
        self.assertTrue(set(partial).issubset(expected))
        self.assertEqual(partial, sorted(partial))

    def test_skipped_private_names_count_towards_the_search_budget(self):
        from types import SimpleNamespace
        read = []

        @contextmanager
        def staged(_folder):
            def rows():
                for index in range(20):
                    read.append(index)
                    yield SimpleNamespace(name=s.STAGE + str(index))
            yield rows()

        with patch.object(s.os, 'scandir', staged):
            self.assertEqual(s.search(self.src, 'fixture', max_entries=3), ([], True))
        self.assertEqual(read, [0, 1, 2, 3])

    def test_search_cancel_closes_the_iterator_and_returns_no_partial_hits(self):
        cancel = Event()
        closed = []
        real = os.scandir
        (self.a / 'match.txt').write_text('fixture')

        @contextmanager
        def racing(folder):
            try:
                with real(folder) as listing:
                    def rows():
                        yield next(listing)
                        cancel.set()
                    yield rows()
            finally:
                closed.append(True)

        with patch.object(s.os, 'scandir', racing):
            with self.assertRaises(s.SearchCancelled):
                s.search(self.src, 'match', cancel=cancel)
        self.assertEqual(closed, [True])
        hits, partial = s.search(self.src, 'match')
        self.assertEqual([hit.path for hit in hits], ['match.txt'])
        self.assertFalse(partial)

    def test_create_and_preserve_existing_names(self):
        s.create(self.src, 'Folder π')
        s.create(self.src, 'hello.txt', b'hello')
        self.assertTrue((self.a / 'Folder π').is_dir())
        self.assertEqual((self.a / 'hello.txt').read_bytes(), b'hello')
        self.assertEqual((self.a / 'hello.txt').stat().st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            s.create(self.src, 'hello.txt', b'new')
        self.assertEqual((self.a / 'hello.txt').read_bytes(), b'hello')
        self.assertEqual(s.entries(self.src)[0], ['Folder π', 'hello.txt'])

    def test_copy_streams_64_mib_and_keeps_source(self):
        source = self.a / 'Large image fixture.bin'
        block = bytes(range(256)) * 4096
        expected_hash = hashlib.sha256()
        with source.open('wb') as handle:
            for _ in range(64):
                handle.write(block)
                expected_hash.update(block)
        stats = s.inspect(self.src, source.name)
        s.copy(self.src, source.name, stats, self.dst, 'Local export.bin')
        dest = self.b / 'Local export.bin'
        self.assertEqual(dest.stat().st_size, 64 * 1024 * 1024)
        with dest.open('rb') as handle:
            actual = hashlib.sha256()
            while chunk := handle.read(1024 * 1024):
                actual.update(chunk)
        self.assertEqual(actual.hexdigest(), expected_hash.hexdigest())
        self.assertEqual(source.stat().st_size, dest.stat().st_size)

    def test_cancel_after_staging_first_chunk(self):
        source = self.a / 'Cancelable.bin'
        source.write_bytes(b'Q' * (2 * s.BUFFER))
        control = s.CopyControl()
        advance = control.advance
        def stop(count):
            self.assertTrue(control.cancel())
            advance(count)
        with patch.object(control, 'advance', side_effect=stop):
            with self.assertRaises(s.CopyCancelled):
                s.copy(self.src, source.name, s.inspect(self.src, source.name), self.dst, 'Unpublished', control)
        self.assertEqual(control.copied_bytes, s.BUFFER)
        self.assertEqual(list(self.b.iterdir()), [])
        self.assertEqual(source.stat().st_size, 2 * s.BUFFER)

    def test_cancel_does_not_report_success_after_publication(self):
        (self.a / 'Small.txt').write_bytes(b'committed')
        control = s.CopyControl()
        s.copy(self.src, 'Small.txt', s.inspect(self.src, 'Small.txt'), self.dst, 'Committed.txt', control)
        self.assertFalse(control.cancel())
        self.assertEqual((self.b / 'Committed.txt').read_bytes(), b'committed')

    def test_copy_folder_and_refuse_existing_destination(self):
        (self.a / 'Tree' / 'Nested').mkdir(parents=True)
        (self.a / 'Tree' / 'Nested' / 'File.txt').write_bytes(b'from the tree')
        stats = s.inspect(self.src, 'Tree')
        s.copy(self.src, 'Tree', stats, self.dst, 'Tree copy')
        self.assertEqual((self.b / 'Tree copy' / 'Nested' / 'File.txt').read_bytes(), b'from the tree')
        with self.assertRaises(FileExistsError):
            s.copy(self.src, 'Tree', stats, self.dst, 'Tree copy')
        self.assertEqual(list(self.b.iterdir()), [self.b / 'Tree copy'])

    def test_receipt_rechecks_nested_source_and_destination(self):
        (self.a / 'Tree' / 'Nested').mkdir(parents=True)
        original = self.a / 'Tree' / 'Nested' / 'File.txt'
        original.write_bytes(b'fixture first')
        stats = s.inspect(self.src, 'Tree')
        receipt = s.copy(self.src, 'Tree', stats, self.dst, 'Copy', receipt=True)
        self.assertEqual(len(receipt), 3)
        s.verify_copied_tree(self.src, 'Tree', self.dst, 'Copy', receipt)
        copied = self.b / 'Copy' / 'Nested' / 'File.txt'
        self.assertEqual(copied.read_bytes(), original.read_bytes())
        before = original.stat()
        original.write_bytes(b'fixture after')  # same length, mtime reset; ctime changes
        os.utime(original, ns=(before.st_atime_ns, before.st_mtime_ns))
        # Model an OS reporting the same change time. The byte check still refuses.
        coarse_time = lambda info: (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns)
        with patch.object(s, 'identity', coarse_time), self.assertRaisesRegex(ValueError, 'File bytes changed'):
            s.verify_copied_tree(self.src, 'Tree', self.dst, 'Copy', receipt)
        self.assertEqual(s.identity(s.inspect(self.src, 'Tree')), s.identity(stats))  # child-only change
        copied_path = self.b / 'Fresh' / 'Nested' / 'File.txt'
        fresh = s.copy(self.src, 'Tree', stats, self.dst, 'Fresh', receipt=True)
        copied_path.write_bytes(b'changed destination')
        with self.assertRaisesRegex(ValueError, 'changed'):
            s.verify_copied_tree(self.src, 'Tree', self.dst, 'Fresh', fresh)
        self.assertEqual(original.read_bytes(), b'fixture after')

    def test_tree_with_local_recovery_state_is_not_published_for_move(self):
        (self.a / 'Tree').mkdir()
        (self.a / 'Tree' / 'file').write_bytes(b'keep recovery')
        with s.folder(str(self.a / 'Tree')) as child:
            s.trash(child, 'file', s.inspect(child, 'file'))
            self.assertEqual(s.list_trash(child)[0][0][1], 'file')
        stats = s.inspect(self.src, 'Tree')
        with self.assertRaisesRegex(ValueError, 'Trash or staging'):
            s.copy(self.src, 'Tree', stats, self.dst, 'Skip existing Trash', receipt=True)
        self.assertEqual(list(self.b.iterdir()), [])
        s.copy(self.src, 'Tree', stats, self.dst, 'Separate copy')
        self.assertEqual(list((self.b / 'Separate copy').iterdir()), [])

    def test_move_and_rename_never_replace(self):
        (self.a / 'first').write_bytes(b'one')
        (self.b / 'existing').write_bytes(b'two')
        stats = s.inspect(self.src, 'first')
        with self.assertRaises(FileExistsError):
            s.move(self.src, 'first', stats, self.dst, 'existing')
        self.assertEqual((self.b / 'existing').read_bytes(), b'two')
        s.move(self.src, 'first', stats, self.dst, 'moved')
        s.move(self.dst, 'moved', s.inspect(self.dst, 'moved'), self.dst, 'renamed')
        self.assertEqual((self.b / 'renamed').read_bytes(), b'one')
        self.assertFalse((self.a / 'first').exists())

    def test_trash_restores_directory_without_overwrite(self):
        (self.a / 'Old folder').mkdir()
        (self.a / 'Old folder' / 'note.txt').write_bytes(b'recover me')
        token = s.trash(self.src, 'Old folder', s.inspect(self.src, 'Old folder'))
        self.assertEqual(s.list_trash(self.src), ([(token, 'Old folder')], False))
        self.assertEqual(s.entries(self.src), ([], False))
        (self.a / 'Old folder').mkdir()
        with self.assertRaises(FileExistsError):
            s.restore(self.src, token)
        self.assertEqual(list((self.a / 'Old folder').iterdir()), [])
        (self.a / 'Old folder').rmdir()
        self.assertEqual(s.restore(self.src, token), 'Old folder')
        self.assertEqual((self.a / 'Old folder' / 'note.txt').read_bytes(), b'recover me')
        self.assertEqual(s.list_trash(self.src), ([], False))

    def replace_fixture_text(self, target, content):
        selected = s.inspect(self.src, target.name)
        return s.replace_text(self.src, target.name, selected, content, original=s.edit_bytes(self.src, target.name, selected))

    def test_replace_requires_the_open_editor_bytes(self):
        target = self.a / 'Draft.txt'
        target.write_bytes(b'April notes\n')
        selected = s.inspect(self.src, target.name)
        _, _, source = s.read_edit_text(self.src, target.name, selected)
        self.assertEqual(source, target.read_bytes())
        with self.assertRaisesRegex(ValueError, 'file bytes changed'):
            s.replace_text(self.src, target.name, selected, b'New notes\n', original=b'Other notes\n')
        self.assertEqual(target.read_bytes(), source)
        self.assertEqual(s.list_trash(self.src), ([], False))

    def test_text_replace_keeps_revision_for_recovery(self):
        target = self.a / 'Draft.txt'
        target.write_bytes(b'old draft\n')
        target.chmod(0o640)
        token = self.replace_fixture_text(target, b'new draft\n')
        self.assertEqual(target.read_bytes(), b'new draft\n')
        self.assertEqual(target.stat().st_mode & 0o777, 0o640)
        self.assertIn((token, target.name), s.list_trash(self.src)[0])
        with self.assertRaises(FileExistsError):
            s.restore(self.src, token)
        s.move(self.src, target.name, s.inspect(self.src, target.name), self.src, 'New draft.txt')
        self.assertEqual(s.restore(self.src, token), target.name)
        self.assertEqual(target.read_bytes(), b'old draft\n')

    def test_text_encodings_preserve_mark_endianness_and_exact_recovery_bytes(self):
        cases = [(b'', 'utf-8'), (BOM_UTF8, 'utf-8'), (BOM_UTF16_LE, 'utf-16-le'), (BOM_UTF16_BE, 'utf-16-be')]
        original = 'First line café π 🌱\r\nSecond line\r\n'
        changed = original + '日本語\r\n'
        for i, (mark, codec) in enumerate(cases):
            target = self.a / f'encoding-{i}.txt'
            before = mark + original.encode(codec)
            target.write_bytes(before)
            selected = s.inspect(self.src, target.name)
            text, encoding, snapshot = s.read_edit_text(self.src, target.name, selected)
            self.assertEqual(snapshot, before)
            self.assertEqual(text, original)
            updated = encode_text(changed, encoding)
            self.assertEqual(updated, mark + changed.encode(codec))
            token = s.replace_text(self.src, target.name, selected, updated, original=snapshot)
            self.assertEqual(target.read_bytes(), updated)
            restored = target.name + '.original'
            s.restore(self.src, token, restored)
            self.assertEqual((self.a / restored).read_bytes(), before)

    def test_bad_encoding_or_oversize_refused_before_recovery_write(self):
        target = self.a / 'marked.txt'
        original = BOM_UTF16_BE + 'safe text'.encode('utf-16-be')
        target.write_bytes(original)
        bad = [BOM_UTF8 + b'wrong mark', BOM_UTF16_LE + b'D\x00', BOM_UTF16_BE + b'\xd8\x00',
               BOM_UTF16_BE + b'\x00\x00', BOM_UTF16_BE + 'x'.encode('utf-16-be') * (s.EDIT // 2)]
        for content in bad:
            with self.assertRaises(ValueError):
                self.replace_fixture_text(target, content)
        self.assertEqual(target.read_bytes(), original)
        for payload in [BOM_UTF32_BE + 'X'.encode('utf-32-be'), b'X\x00Y\x00', b'\xff', BOM_UTF16_BE + b'\x00']:
            with self.assertRaises(ValueError):
                decode_text(payload)
        with self.assertRaisesRegex(ValueError, 'byte-order mark'):
            encode_text('\ufeffunexpected mark', decode_text(b'plain')[1])
        self.assertEqual(s.list_trash(self.src), ([], False))

    def test_partial_text_preview_does_not_show_split_unicode(self):
        for mark, codec in [(b'', 'utf-8'), (BOM_UTF16_BE, 'utf-16-be'), (BOM_UTF16_LE, 'utf-16-le')]:
            sample = mark + 'Text café🌱'.encode(codec)
            self.assertEqual(decode_text(sample[:-1], complete=False)[0], 'Text café')
            with self.assertRaises(ValueError):
                decode_text(sample[:-1])

    def test_restore_alternate_name_keeps_both_versions_and_refuses_replacement(self):
        current = self.a / 'Draft.txt'
        current.write_bytes(b'previous draft')
        token = self.replace_fixture_text(current, b'new draft')
        occupied = self.a / 'Occupied.txt'
        occupied.write_bytes(b'already here')
        with self.assertRaises(FileExistsError):
            s.restore(self.src, token, occupied.name)
        self.assertEqual(occupied.read_bytes(), b'already here')
        self.assertEqual(s.restore(self.src, token, 'Previous draft.txt'), 'Previous draft.txt')
        self.assertEqual((self.a / 'Previous draft.txt').read_bytes(), b'previous draft')
        self.assertEqual(current.read_bytes(), b'new draft')

    def test_interrupted_edit_staging_is_not_offered_as_recovery(self):
        target = self.a / 'Draft.txt'
        target.write_bytes(b'original')
        with patch.object(s, '_rename', side_effect=InterruptedError('fixture before commit')):
            with self.assertRaises(InterruptedError):
                self.replace_fixture_text(target, b'staged')
        self.assertEqual(target.read_bytes(), b'original')
        self.assertEqual(s.list_trash(self.src), ([], True))

    def test_interruption_after_swap_keeps_original_recoverable(self):
        target = self.a / 'Draft.txt'
        target.write_bytes(b'original')
        rename_now = s._rename
        def after_swap(*args):
            rename_now(*args)
            raise InterruptedError('fixture after commit')
        with patch.object(s, '_rename', side_effect=after_swap):
            with self.assertRaises(InterruptedError):
                self.replace_fixture_text(target, b'updated')
        self.assertEqual(target.read_bytes(), b'updated')
        items, extra = s.list_trash(self.src)
        self.assertEqual([name for _, name in items], [target.name])
        self.assertFalse(extra)
        target.rename(self.a / 'Updated draft.txt')
        s.restore(self.src, items[0][0])
        self.assertEqual(target.read_bytes(), b'original')

    def test_permissions_and_changed_entry(self):
        source = self.a / 'Read only.txt'
        source.write_bytes(b'original')
        source.chmod(0o400)
        with self.assertRaises(PermissionError):
            self.replace_fixture_text(source, b'updated')
        self.assertEqual(source.read_bytes(), b'original')
        self.b.chmod(0o777)
        with self.assertRaises(PermissionError):
            s.create(self.dst, 'Denied.txt', b'must not appear')
        self.assertEqual(list(self.b.iterdir()), [])
        old = s.inspect(self.src, source.name)
        source.chmod(0o600)
        with self.assertRaisesRegex(ValueError, 'changed'):
            s.trash(self.src, source.name, old)
        self.assertTrue(source.exists())

    def test_link_not_followed_and_non_entry_name_denied(self):
        (self.b / 'Protected fixture.txt').write_bytes(b'other folder')
        (self.a / 'Shortcut').symlink_to(self.b / 'Protected fixture.txt')
        (self.a / 'Folder shortcut').symlink_to(self.b, target_is_directory=True)
        with self.assertRaises(ValueError):
            s.read(self.src, 'Shortcut')
        with self.assertRaises(OSError):
            with s.folder(str(self.a / 'Folder shortcut')):
                self.fail('A folder link should not open')
        with self.assertRaises(ValueError):
            s.create(self.src, '.', b'not an entry')
        self.assertEqual(s.search(self.src, 'Protected'), ([], False))
        self.assertEqual((self.b / 'Protected fixture.txt').read_bytes(), b'other folder')

    def test_off_by_default_and_ssh_refused_before_gtk(self):
        launch = [sys.executable, '-I', str(APP / 'window.py')]
        off = subprocess.run(launch, capture_output=True, text=True, check=False)
        self.assertEqual(off.returncode, 2)
        self.assertIn('Off by default', off.stderr)
        ssh = subprocess.run(launch + ['--enable-owner-files'], capture_output=True, text=True,
                             check=False, env={**os.environ, 'SSH_CONNECTION': 'disposable-fixture'})
        self.assertEqual(ssh.returncode, 2)
        self.assertIn('SSH sessions are not supported', ssh.stderr)


if __name__ == '__main__':
    if sys.platform != 'linux' or os.getuid() == 0:
        sys.exit('Run the Linux fixture as an ordinary unprivileged user.')
    unittest.main(verbosity=2)
