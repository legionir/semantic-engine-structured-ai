#!/usr/bin/env python3
"""Register the unpacked Linux companion in the current user's application menu."""
import os
import stat
import sys
from contextlib import contextmanager
from pathlib import Path

APP_ID = 'io.agentos.OwnerFiles.desktop'
APP_FILES = ('window.py', 'session.py', 'storage.py', 'dialogs.py', 'transfers.py', 'register.py',
             'file_preview.py', 'image_preview.py', 'pdf_preview.py', 'text_encoding.py')


def exec_arg(value):
    if not os.path.isabs(value) or '%' in value or '\x00' in value or not value.isprintable():
        raise ValueError('The launcher needs printable absolute paths without percent signs.')
    return '"' + ''.join(('\\' if char in '\\"`$' else '') + char for char in value) + '"'


def desktop_file(python, script):
    command = (exec_arg(python) + ' -I ' + exec_arg(script) + ' --enable-owner-files').replace('\\', '\\\\')
    return '\n'.join((
        '[Desktop Entry]', 'Type=Application', 'Name=Agent OS Owner File Manager',
        'Comment=Manage local files with your Linux desktop account', 'Icon=system-file-manager',
        f'Exec={command}', 'Terminal=false', 'StartupNotify=false', 'Categories=System;FileTools;GTK;',
        ''
    )).encode('utf-8')


def good_owner(info, allow_sticky=False):
    if info.st_uid not in (0, os.geteuid()):
        return False
    if info.st_mode & 0o022:
        return allow_sticky and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
    return True


@contextmanager
def safe_directory(storage, value, create=False):
    if not value.startswith('/') or value.startswith('//'):
        raise ValueError('The app folder and XDG data paths must be absolute local paths.')
    current = os.open('/', storage.DIR | os.O_PATH)
    try:
        for entry in value.split('/'):
            if not entry:
                continue
            storage.name(entry)
            try:
                child = os.open(entry, storage.DIR | os.O_PATH, dir_fd=current)
            except FileNotFoundError:
                if not create or not good_owner(os.fstat(current)):
                    raise
                try:
                    os.mkdir(entry, 0o700, dir_fd=current)
                except FileExistsError:
                    pass
                child = os.open(entry, storage.DIR | os.O_PATH, dir_fd=current)
            os.close(current)
            current = child
            info = os.fstat(current)
            if not good_owner(info, allow_sticky=True):
                raise PermissionError('A launcher path passes through a folder another OS account can change.')
        final = os.fstat(current)
        if final.st_uid != os.geteuid() or not good_owner(final):
            raise PermissionError('Use a final folder owned and protected by your OS user.')
        with storage.fd(os.open('.', storage.DIR, dir_fd=current)) as result:
            yield result
    finally:
        os.close(current)


def check_payload(storage, directory):
    with safe_directory(storage, directory) as payload:
        for entry in APP_FILES:
            info = storage.inspect(payload, entry)
            if not storage.is_regular(info) or info.st_uid != os.geteuid() or info.st_mode & 0o022:
                raise PermissionError('The app files must be ordinary user-owned files without other-user write access.')


def launch_path():
    import pwd
    data = os.environ.get('XDG_DATA_HOME') or str(Path(pwd.getpwuid(os.getuid()).pw_dir) / '.local' / 'share')
    return data.rstrip('/') + '/applications'


def main():
    if sys.platform != 'linux' or sys.version_info < (3, 10):
        print('This launcher requires Linux and Python 3.10 or newer.', file=sys.stderr)
        return 2
    if sys.argv[1:] not in (['--install-local-launcher'], ['--remove-local-launcher']):
        print('Choose --install-local-launcher or --remove-local-launcher. No menu change was made.', file=sys.stderr)
        return 2
    sys.dont_write_bytecode = True
    source = str(Path(__file__).resolve().parent)
    sys.path.insert(0, source)
    from session import local_owner_error
    try:
        error = local_owner_error()
        if error:
            raise PermissionError(error)
        import storage
        install = sys.argv[1] == '--install-local-launcher'
        menu = launch_path()
        template = desktop_file(os.path.realpath(sys.executable), source + '/window.py')
        if install:
            check_payload(storage, source)
        with safe_directory(storage, menu, create=install) as target:
            if install:
                storage.create(target, APP_ID, template)
            else:
                before = storage.inspect(target, APP_ID)
                if before.st_uid != os.geteuid() or before.st_mode & 0o022:
                    raise PermissionError('This launcher is not owned and protected by your OS user.')
                with storage.file_for_read(target, APP_ID, before) as stream:
                    if stream.read(len(template) + 1) != template:
                        raise ValueError('The existing launcher does not belong to this unpacked copy. It was left untouched.')
                storage.check_identity(storage.inspect(target, APP_ID), before)
                os.unlink(APP_ID, dir_fd=target)
    except ImportError:
        print('Launcher not changed: unpack a complete File Manager copy and try again.', file=sys.stderr)
        return 1
    except FileExistsError:
        print('A launcher with this ID already exists. No launcher was replaced.', file=sys.stderr)
        return 1
    except (OSError, ValueError) as error:
        print('Launcher not changed:', str(error), file=sys.stderr)
        return 1
    print(('Installed: ' if install else 'Removed: ') + menu + '/' + APP_ID)
    return 0


if __name__ == '__main__':
    sys.exit(main())
