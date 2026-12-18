#!/usr/bin/env python3
"""Build the private standalone marketplace review starter from exact tracked bytes."""
import argparse
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
STARTER = 'docs/agent-os/marketplace-starter/'
PREFIX = 'agent-os-marketplace-starter/'
FILES = {
    name: STARTER + name for name in (
        'START-HERE.md', 'catalog-repo/README.md', 'catalog-repo/CONTRIBUTING.md',
        'catalog-repo/POLICY.md', 'catalog-repo/catalog.json', 'catalog-repo/.github/PULL_REQUEST_TEMPLATE.md',
        'offline-tools/check.mjs', 'examples/welcome-card.package.json', 'examples/welcome-card.index-entry.json',
    )
}
FILES['offline-tools/portable-package.mjs'] = 'web/public/shared/portable-package.mjs'


def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args], timeout=15)


def data_for(revision, name):
    path = FILES[name]
    entry = git('ls-tree', '-z', revision, '--', path)
    if not entry.startswith(b'100644 blob ') or entry.count(b'\0') != 1:
        raise ValueError('Missing or unexpected tracked starter file.')
    metadata, stored_path = entry.removesuffix(b'\0').split(b'\t')
    if stored_path != path.encode():
        raise ValueError('Wrong tracked starter file.')
    oid = metadata.split()[2].decode('ascii')
    if int(git('cat-file', '-s', oid)) > 128 * 1024:
        raise ValueError('Starter file exceeded its budget.')
    return git('cat-file', 'blob', oid)


def main(output):
    if git('status', '--porcelain'):
        raise ValueError('Build from a clean private source checkout.')
    revision = git('rev-parse', 'HEAD').decode('ascii').strip()
    dest = output.resolve()
    if ROOT in dest.parents or dest.suffix != '.zip':
        raise ValueError('Choose a new .zip outside the source checkout.')
    entries = {PREFIX + name: data_for(revision, name) for name in FILES}
    entries[PREFIX + 'SOURCE.txt'] = (
        f'Private design starter from exact source {revision}\n'
        'The checker uses the exact committed Agent OS static-package codec.\n'
        'The offline tools are for private review and are not part of catalog-repo.\n'
        'No permission to publish or open intake is conveyed by this archive.\n'
    ).encode()
    scratch = BytesIO()
    with zipfile.ZipFile(scratch, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name, body in sorted(entries.items()):
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, body)
    with zipfile.ZipFile(scratch) as archive:
        if archive.namelist() != sorted(entries) or any(archive.read(name) != body for name, body in entries.items()):
            raise ValueError('Archive did not match the verified starter inventory.')
    try:
        with os.fdopen(os.open(output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as stream:
            stream.write(scratch.getbuffer())
    except FileExistsError as cause:
        raise ValueError('Choose a new path; the existing archive was not replaced.') from cause
    print(f'{revision} {len(entries)} files {sha256(output.read_bytes()).hexdigest()} {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    try:
        main(parser.parse_args().output)
    except (ValueError, OSError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        parser.exit(1, f'{error}\n')
