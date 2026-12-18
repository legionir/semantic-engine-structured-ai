"""Install, launch, and remove only a disposable native application entry."""
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
NAME = 'io.agentos.OwnerFiles.desktop'
BUNDLE_FILES = ('window.py', 'session.py', 'storage.py', 'dialogs.py', 'transfers.py', 'register.py', 'file_preview.py', 'image_preview.py', 'pdf_preview.py', 'text_encoding.py', 'README.md')


def check(result, message):
    if not result:
        raise AssertionError(message)


def run(executable, *arguments, env=None):
    return subprocess.run([executable, *map(str, arguments)], text=True, capture_output=True, env=env, timeout=15)


def local_launch(entry, env):
    import gi
    gi.require_version('Gdk', '3.0')
    from gi.repository import Gdk, Gio, GLib
    for key, value in env.items():
        os.environ[key] = value
    app = Gio.DesktopAppInfo.new_from_filename(str(entry))
    check(app is not None, 'GIO parsed the installed desktop entry')
    check(app.get_name() == 'Agent OS Owner File Manager', 'Menu title is right')
    seen = []
    try:
        check(app.launch_uris_as_manager([], None, GLib.SpawnFlags.DO_NOT_REAP_CHILD, None, None,
                                         lambda _entry, pid, *_rest: seen.append(pid), None), 'GIO actually launched the app')
        check(len(seen) == 1, 'Exactly one process was launched')
        pid = seen[0]
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            windows = run('xdotool', 'search', '--onlyvisible', '--pid', pid, '--name', 'Agent OS | Owner File Manager')
            if windows.returncode == 0 and windows.stdout.strip():
                break
            time.sleep(0.07)
        else:
            raise AssertionError('No native window appeared for the launched process')
        shot = os.environ.get('LAUNCHER_SMOKE_SHOT')
        if shot:
            details = run('xwininfo', '-id', windows.stdout.split()[0])
            check(details.returncode == 0, 'Native geometry readable')
            dims = [int(re.search(rf'{field}:\s+(-?\d+)', details.stdout)[1])
                    for field in ('Absolute upper-left X', 'Absolute upper-left Y', 'Width', 'Height')]
            pix = Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), *dims)
            check(pix is not None, 'Native window has visible pixels')
            pix.savev(shot, 'png', [], [])
    finally:
        for pid in seen:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


def test(source):
    with tempfile.TemporaryDirectory(prefix='owner-launcher-fixture-') as directory:
        root = Path(directory)
        payload = root / 'Owner Files α $release'
        payload.mkdir(mode=0o700)
        for name in BUNDLE_FILES:
            shutil.copyfile(source / name, payload / name)
        data = root / 'Empty User Data β'
        menu = data / 'applications'
        entry = menu / NAME
        env = {**os.environ, 'XDG_DATA_HOME': str(data), 'NO_AT_BRIDGE': '1'}
        flag = '--install-local-launcher'
        without_flag = run(sys.executable, '-I', payload / 'register.py', env=env)
        check(without_flag.returncode == 2 and not data.exists(), 'Off by default')
        codec = payload / 'text_encoding.py'
        moved = root / 'text_encoding.py'
        codec.rename(moved)
        incomplete = run(sys.executable, '-I', payload / 'register.py', flag, env=env)
        check(incomplete.returncode == 1 and 'unpack a complete File Manager copy' in incomplete.stderr and not data.exists(),
              'An incomplete standalone copy writes no launcher')
        moved.rename(codec)
        install = run(sys.executable, '-I', payload / 'register.py', flag, env=env)
        check(install.returncode == 0, install.stderr)
        check([item.name for item in menu.iterdir()] == [NAME], 'Only the dedicated application entry was installed')
        original = entry.read_bytes()
        check(b'--enable-owner-files' in original and b'MimeType' not in original and b'DBusActivatable' not in original,
              'Launch opts in locally without URL/file association or D-Bus registration')
        valid = run('desktop-file-validate', entry)
        check(valid.returncode == 0, valid.stderr or valid.stdout)
        again = run(sys.executable, '-I', payload / 'register.py', flag, env=env)
        check(again.returncode == 1 and entry.read_bytes() == original, 'No silent overwrite')
        local_launch(entry, env)
        remove_flag = '--remove-local-launcher'
        entry.write_bytes(b'[Desktop Entry]\nName=Unrelated fixture entry\n')
        foreign = run(sys.executable, '-I', payload / 'register.py', remove_flag, env=env)
        check(foreign.returncode == 1 and entry.read_bytes().endswith(b'Unrelated fixture entry\n'), 'No unrelated removal')
        entry.write_bytes(original)
        uninstall = run(sys.executable, '-I', payload / 'register.py', remove_flag, env=env)
        check(uninstall.returncode == 0 and not entry.exists(), uninstall.stderr or 'Entry still installed')
        check(all((payload / name).is_file() for name in BUNDLE_FILES), 'No payload files were removed')
        print('PASS: installed one private desktop entry, no overwrite, GIO opened the real native window from a standalone copy, exact removal only')


if __name__ == '__main__':
    test(Path(sys.argv[1]).resolve() if len(sys.argv) == 2 else ROOT / 'local' / 'owner-files')
