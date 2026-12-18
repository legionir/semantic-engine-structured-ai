#!/usr/bin/env python3
"""Build and verify one private Linux owner-window archive without installing it."""
import argparse
import gzip
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile
import tempfile

PREFIX = 'agent-os-owner-files'
SOURCE = 'local/owner-files/'
FILES = frozenset(('README.md', 'dialogs.py', 'file_preview.py', 'image_preview.py', 'pdf_preview.py', 'register.py',
                   'session.py', 'storage.py', 'text_encoding.py', 'transfers.py', 'window.py'))
MAX_BYTES = 2 * 1024 * 1024


def git(root, *arguments):
    return subprocess.check_output(['git', '-C', str(root), *arguments], timeout=20)


def source_files(root, revision):
    entries = {}
    budget = MAX_BYTES
    for entry in filter(None, git(root, 'ls-tree', '-r', '-z', revision, SOURCE).split(b'\0')):
        meta, name = entry.decode('ascii').split('\t', 1)
        mode, kind, oid = meta.split()
        name = name.removeprefix(SOURCE)
        if name not in FILES or name in entries or kind != 'blob' or mode not in ('100644', '100755'):
            raise ValueError('Unexpected native source entry or mode.')
        amount = int(git(root, 'cat-file', '-s', oid))
        budget -= amount
        if budget < 0 or amount <= 0:
            raise ValueError('Native source exceeds the fixture budget.')
        data = git(root, 'cat-file', 'blob', oid)
        if len(data) != amount:
            raise ValueError('Unexpected native source length.')
        entries[name] = (int(mode, 8) & 0o777, data)
    if entries.keys() != FILES:
        raise ValueError('The native source inventory is incomplete.')
    return entries


def build(destination, entries):
    with gzip.GzipFile(fileobj=destination, mode='wb', filename='', mtime=0) as compressed, \
            tarfile.open(fileobj=compressed, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        folder = tarfile.TarInfo(PREFIX)
        folder.type, folder.mode = tarfile.DIRTYPE, 0o755
        archive.addfile(folder)
        for name, (mode, data) in sorted(entries.items()):
            item = tarfile.TarInfo(f'{PREFIX}/{name}')
            item.size, item.mode = len(data), mode
            archive.addfile(item, BytesIO(data))


def verify(candidate, entries):
    with tarfile.open(candidate, 'r:gz') as archive:
        items = archive.getmembers()
        expected = [PREFIX] + [f'{PREFIX}/{name}' for name in sorted(entries)]
        if [item.name for item in items] != expected or not items[0].isdir() or items[0].mode != 0o755:
            raise ValueError('Native archive has an unexpected inventory.')
        for item in items[1:]:
            mode, data = entries[item.name.removeprefix(f'{PREFIX}/')]
            if not item.isfile() or item.mode != mode or item.size != len(data) or archive.extractfile(item).read() != data:
                raise ValueError('Native archive content or mode does not match the exact Git source.')


def require_exact_archive(archive, entries):
    reference = BytesIO()
    build(reference, entries)
    expected = reference.getvalue()
    # Compare bounded raw bytes. Do not parse or extract the supplied archive.
    descriptor = os.open(archive, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    with os.fdopen(descriptor, 'rb') as source:
        first = os.fstat(source.fileno())
        if not stat.S_ISREG(first.st_mode) or first.st_size != len(expected) or source.read(len(expected) + 1) != expected:
            raise ValueError('This archive does not match the native payload from this checkout.')
        final = archive.lstat()
        identity = lambda row: (row.st_dev, row.st_ino, row.st_mode, row.st_size, row.st_mtime_ns, row.st_ctime_ns)
        if identity(first) != identity(os.fstat(source.fileno())) or identity(first) != identity(final):
            raise ValueError('The supplied archive changed during verification.')
    return sha256(expected).hexdigest()


def main(output, check_only=False):
    root = Path(__file__).resolve().parents[1]
    if sys.platform != 'linux' or git(root, 'status', '--porcelain'):
        raise ValueError('Use a clean Linux checkout.')
    revision = git(root, 'rev-parse', '--verify', 'HEAD').decode('ascii').strip()
    if not re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}', revision):
        raise ValueError('Could not identify the checked source revision.')
    entries = source_files(root, revision)
    if check_only:
        digest = require_exact_archive(output, entries)
        print(json.dumps({'sourceCommit': revision, 'files': len(entries), 'sha256': digest, 'verified': True}))
        return
    parent = output.parent.resolve(strict=True)
    if parent == root or root in parent.parents or not output.name.endswith('.tar.gz'):
        raise ValueError('Choose a new .tar.gz file outside the source checkout.')
    details = parent.stat()
    if not stat.S_ISDIR(details.st_mode) or details.st_uid != os.getuid() or details.st_mode & 0o022:
        raise ValueError('Use a trusted output folder you own that other users cannot write to.')
    with tempfile.TemporaryDirectory(prefix='.native-build-', dir=parent) as staging:
        candidate = Path(staging) / 'candidate.tar.gz'
        with candidate.open('xb') as target:
            os.fchmod(target.fileno(), 0o600)
            build(target, entries)
            target.flush()
            os.fsync(target.fileno())
        verify(candidate, entries)
        digest = sha256(candidate.read_bytes()).hexdigest()
        os.link(candidate, parent / output.name)  # Never replace any previous file.
    print(json.dumps({'sourceCommit': revision, 'files': len(entries), 'sha256': digest}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify', action='store_true', help='Compare an existing archive without extracting or writing it')
    parser.add_argument('output', type=Path, help='New private .tar.gz output, or existing archive with --verify')
    try:
        args = parser.parse_args()
        main(args.output, args.verify)
    except (ValueError, OSError, subprocess.SubprocessError, tarfile.TarError) as error:
        parser.exit(1, f'Native archive check failed: {error}\n')
