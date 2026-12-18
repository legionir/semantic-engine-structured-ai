"""Linux-only descriptor-relative storage for the interactive OS-owner tool.

No HTTP, package, project, agent, or command capability is exposed here.
"""
import ctypes
import errno
import os
import re
import stat
import uuid
from contextlib import contextmanager
from hashlib import sha256
from threading import Event, Lock
from typing import NamedTuple

from text_encoding import decode_text

TRASH = '.agent-os-owner-trash'
STAGE = '.agent-os-stage-'
RECOVERY_ENTRY = 'entry'
RECOVERY_RECORD = 'record'
RENAME_NOREPLACE = 1
RENAME_EXCHANGE = 2
DIR = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
READ = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC
NEW = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
BUFFER = 1024 * 1024
PREVIEW = 8192
MAX_LISTING_ENTRIES = 10_000
EDIT = 65536
SAFE_TOKEN = re.compile('[0-9a-f]{32}\\Z')


class CopyCancelled(Exception):
    """Copy canceled before publication of the destination entry."""


class SearchCancelled(Exception):
    """Filename search canceled before results are shown."""


class CopyControl:
    def __init__(self):
        self.stopping = Event()
        self.commit_guard = Lock()
        self.committed = False
        self.copied_bytes = 0

    def check(self):
        if self.stopping.is_set():
            raise CopyCancelled('Copy canceled before publication.')

    def advance(self, count):
        self.copied_bytes += count
        self.check()

    def cancel(self):
        if not self.commit_guard.acquire(blocking=False):
            return False
        try:
            if self.committed:
                return False
            self.stopping.set()
            return True
        finally:
            self.commit_guard.release()

    def publish(self, operation):
        with self.commit_guard:
            self.check()
            operation()
            self.committed = True


def name(value):
    if not value or value in ('.', '..', TRASH) or value.startswith(STAGE) or '/' in value or '\x00' in value:
        raise ValueError('Enter one ordinary entry name, not a path or reserved name.')
    return value


def identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def node_id(info):
    return info.st_dev, info.st_ino


def is_regular(info):
    return stat.S_ISREG(info.st_mode)


def is_directory(info):
    return stat.S_ISDIR(info.st_mode)


def check_identity(actual, expected):
    if identity(actual) != identity(expected):
        raise ValueError('The selected entry changed. Review it and retry.')


def mutable_parent(folder):
    info = os.fstat(folder)
    if info.st_uid not in (0, os.geteuid()) or info.st_mode & 0o022:
        raise PermissionError('Changes need an owner- or root-owned folder without group or public write access.')
    if info.st_mode & (stat.S_ISUID | stat.S_ISGID):
        raise PermissionError('Changes in set-ID folders are not supported.')


def _rename(source, old, destination, new, flags):
    libc = ctypes.CDLL(None, use_errno=True)
    fn = getattr(libc, 'renameat2', None)
    if fn is None:
        raise OSError(errno.ENOTSUP, 'This Linux runtime does not support safe atomic moves.')
    fn.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    fn.restype = ctypes.c_int
    if fn(source, os.fsencode(old), destination, os.fsencode(new), flags) != 0:
        code = ctypes.get_errno()
        if code == errno.EXDEV:
            raise OSError(code, 'Cross-filesystem move is unavailable. Copy, verify, then move the original to Trash.')
        raise OSError(code, os.strerror(code))


@contextmanager
def fd(opened):
    try:
        yield opened
    finally:
        os.close(opened)


@contextmanager
def folder(path):
    if not path.startswith('/') or path.startswith('//'):
        raise ValueError('Enter an absolute local folder path beginning with one slash.')
    current = os.open('/', DIR | os.O_PATH)
    try:
        for component in path.split('/')[1:]:
            if not component:
                continue
            following = os.open(name(component), DIR | os.O_PATH, dir_fd=current)
            os.close(current)
            current = following
        with fd(os.open('.', DIR, dir_fd=current)) as opened:
            yield opened
    finally:
        os.close(current)


def inspect(directory, entry):
    return os.stat(name(entry), dir_fd=directory, follow_symlinks=False)


@contextmanager
def file_for_read(directory, entry, expected):
    if not is_regular(expected):
        raise ValueError('Only ordinary files can be read. Links, devices and special files are not opened.')
    with fd(os.open(name(entry), READ, dir_fd=directory)) as opened:
        check_identity(os.fstat(opened), expected)
        with os.fdopen(os.dup(opened), 'rb') as stream:
            yield stream


def read(directory, entry, maximum=PREVIEW):
    with file_for_read(directory, entry, inspect(directory, entry)) as stream:
        payload = stream.read(maximum + 1)
    return payload[:maximum], len(payload) > maximum


def entries(directory, maximum=MAX_LISTING_ENTRIES):
    result = []
    with os.scandir(directory) as listing:
        for index, item in enumerate(listing):
            # Bound name reads even when most entries are private staging rows.
            if index == maximum:
                return sorted(result), True
            if item.name == TRASH or item.name.startswith(STAGE):
                continue
            result.append(item.name)
    return sorted(result), False


class SearchHit(NamedTuple):
    path: str
    folder_identity: tuple
    entry_identity: tuple


def check_search_hit(folder, hit):
    if node_id(os.fstat(folder)) != hit.folder_identity or identity(inspect(folder, hit.path.rsplit('/', 1)[-1])) != hit.entry_identity:
        raise ValueError('The search result changed.')


def search(directory, term, max_entries=4000, max_results=100, max_depth=12, cancel=None):
    if not term:
        raise ValueError('Enter a nonempty search term.')
    term = term.casefold()
    hits, scanned, incomplete, stopped = [], 0, False, False

    def check():
        if cancel is not None and cancel.is_set():
            raise SearchCancelled()

    def walk(current, prefix, depth):
        nonlocal scanned, incomplete, stopped
        check()
        containing_folder = None
        with os.scandir(current) as listing:
            for item in listing:
                check()
                if scanned == max_entries or len(hits) == max_results:
                    incomplete = stopped = True
                    return
                # Skipped private names still use the same global scan budget.
                scanned += 1
                if item.name == TRASH or item.name.startswith(STAGE):
                    continue
                relative = (*prefix, item.name)
                if term in item.name.casefold():
                    try:
                        if containing_folder is None:
                            containing_folder = node_id(os.fstat(current))
                        hits.append(SearchHit('/'.join(relative), containing_folder, identity(inspect(current, item.name))))
                    except OSError:
                        incomplete = True
                try:
                    if item.is_dir(follow_symlinks=False):
                        if depth == max_depth:
                            incomplete = True
                        else:
                            with fd(os.open(item.name, DIR, dir_fd=current)) as nested:
                                walk(nested, relative, depth + 1)
                            if stopped:
                                return
                except OSError:
                    incomplete = True
    walk(directory, (), 0)
    check()
    return sorted(hits), incomplete


def _strip_staging(directory):
    with os.scandir(directory) as listing:
        for item in listing:
            if item.is_dir(follow_symlinks=False):
                with fd(os.open(item.name, DIR, dir_fd=directory)) as nested:
                    _strip_staging(nested)
                os.rmdir(item.name, dir_fd=directory)
            else:
                os.unlink(item.name, dir_fd=directory)


@contextmanager
def _stage(directory):
    stage = STAGE + uuid.uuid4().hex
    os.mkdir(stage, 0o700, dir_fd=directory)
    try:
        with fd(os.open(stage, DIR, dir_fd=directory)) as temp:
            yield temp
    finally:
        with fd(os.open(stage, DIR, dir_fd=directory)) as scratch:
            _strip_staging(scratch)
        os.rmdir(stage, dir_fd=directory)


def _write_new(directory, entry, content):
    with os.fdopen(os.open(entry, NEW, 0o600, dir_fd=directory), 'wb') as output:
        output.write(content)
        output.flush()
        os.fsync(output.fileno())


def create(directory, entry, content=None):
    name(entry)
    mutable_parent(directory)
    if content is None:
        os.mkdir(entry, 0o700, dir_fd=directory)
    else:
        with _stage(directory) as temp:
            _write_new(temp, 'new', content)
            _rename(temp, 'new', directory, entry, RENAME_NOREPLACE)


def move(source, entry, expected, destination, new):
    name(entry)
    name(new)
    mutable_parent(source)
    mutable_parent(destination)
    check_identity(inspect(source, entry), expected)
    if not (is_regular(expected) or is_directory(expected)):
        raise ValueError('Only ordinary files and folders can be moved.')
    _rename(source, entry, destination, new, RENAME_NOREPLACE)


def _reject_child(source_info, destination):
    current = os.dup(destination)
    try:
        for _ in range(256):
            here = node_id(os.fstat(current))
            if here == node_id(source_info):
                raise ValueError('A folder cannot be copied into itself.')
            parent = os.open('..', DIR, dir_fd=current)
            os.close(current)
            current = parent
            if node_id(os.fstat(current)) == here:
                return
        raise ValueError('Destination folder ancestry could not be verified.')
    finally:
        os.close(current)


def copy(source, entry, expected, destination, new, control=None, *, receipt=False):
    control = control if control is not None else CopyControl()
    control.check()
    name(entry)
    name(new)
    mutable_parent(destination)
    check_identity(inspect(source, entry), expected)
    if is_directory(expected):
        _reject_child(expected, destination)
    if not (is_regular(expected) or is_directory(expected)):
        raise ValueError('Only ordinary files and folders can be copied.')
    if receipt:
        mutable_parent(source)
        if expected.st_dev != os.fstat(source).st_dev:
            raise ValueError('Mounted folder roots cannot be moved between volumes.')
    remaining = 10000
    checked = {} if receipt else None

    def branch(origin, key, before, target, out, route):
        nonlocal remaining
        control.check()
        remaining -= 1
        if remaining < 0 or len(route) > 32:
            raise ValueError('Copy limit reached (10,000 entries or 32 folder levels).')
        if receipt and (before.st_dev != expected.st_dev or before.st_mode & 0o022):
            raise ValueError('Cross-volume moves cannot include mounted or shared-writable entries.')
        digest = None
        if is_directory(before):
            os.mkdir(out, 0o700, dir_fd=target)
            with fd(os.open(key, DIR, dir_fd=origin)) as left, fd(os.open(out, DIR, dir_fd=target)) as right:
                check_identity(os.fstat(left), before)
                if receipt:
                    mutable_parent(left)
                with os.scandir(left) as listing:
                    for item in listing:
                        child = item.name
                        if child == TRASH or child.startswith(STAGE):
                            if receipt:
                                raise ValueError('This folder contains local Trash or staging data. Keep the original and use a separate Copy.')
                            continue
                        branch(left, child, inspect(left, child), right, child, (*route, child))
                check_identity(os.fstat(left), before)
        elif is_regular(before):
            digest = sha256() if receipt else None
            with file_for_read(origin, key, before) as src:
                with os.fdopen(os.open(out, NEW, 0o600, dir_fd=target), 'wb') as sink:
                    to_copy = before.st_size
                    while to_copy:
                        block = src.read(min(to_copy, BUFFER))
                        if not block:
                            raise ValueError('The source changed during the copy.')
                        sink.write(block)
                        if digest is not None:
                            digest.update(block)
                        to_copy -= len(block)
                        control.advance(len(block))
                    if src.read(1):
                        raise ValueError('The source changed during the copy.')
                    check_identity(os.fstat(src.fileno()), before)
                    sink.flush()
                    os.fsync(sink.fileno())
        else:
            raise ValueError('The folder contains a link or a special file. Nothing was published.')
        if checked is not None:
            checked[route] = (before, inspect(target, out), digest.digest() if digest is not None else None)

    with _stage(destination) as temp:
        branch(source, entry, expected, temp, 'new', ())
        staged = checked[()][1] if receipt else None
        control.publish(lambda: _rename(temp, 'new', destination, new, RENAME_NOREPLACE))
        if staged is not None:
            try:
                published = inspect(destination, new)
            except OSError as error:
                raise ValueError('Copy was published but could not be rechecked. The original was not moved.') from error
            if (node_id(staged), staged.st_mode, staged.st_size, staged.st_mtime_ns) != (
                    node_id(published), published.st_mode, published.st_size, published.st_mtime_ns):
                raise ValueError('The published copy changed. The original was not moved.')
            checked[()] = (expected, published, checked[()][2])
            return checked
    return None


def verify_copied_tree(source, entry, destination, copied, receipt, control=None):
    """Recheck bounded entry identities and exact file bytes before Trash.

    This is not a lock against concurrent writers running as this OS user.
    The original, including any last-minute writes, remains recoverable.
    """
    control = control if control is not None else CopyControl()

    def verify_file(parent, child, expected, digest):
        checksum = sha256()
        with file_for_read(parent, child, expected) as content:
            remaining = expected.st_size
            while remaining:
                data = content.read(min(remaining, BUFFER))
                if not data:
                    raise ValueError('File size changed since the copy.')
                checksum.update(data)
                remaining -= len(data)
                control.advance(len(data))
            if content.read(1) or checksum.digest() != digest:
                raise ValueError('File bytes changed since the copy.')
            check_identity(os.fstat(content.fileno()), expected)

    def verify(parent, key, side):
        visited = 0
        def branch(directory, child, route):
            nonlocal visited
            control.check()
            pair = receipt.get(route)
            if pair is None:
                raise ValueError('A folder gained an entry since the copy.')
            expected = pair[side]
            check_identity(inspect(directory, child), expected)
            visited += 1
            if is_directory(expected):
                with fd(os.open(child, DIR, dir_fd=directory)) as opened:
                    check_identity(os.fstat(opened), expected)
                    with os.scandir(opened) as contents:
                        for row in contents:
                            branch(opened, row.name, (*route, row.name))
                    check_identity(os.fstat(opened), expected)
            else:
                verify_file(directory, child, expected, pair[2])
        branch(parent, key, ())
        if visited != len(receipt):
            raise ValueError('A folder lost an entry since the copy.')
    verify(source, entry, 0)
    verify(destination, copied, 1)


@contextmanager
def _trash(directory, create_if_missing=False):
    if create_if_missing:
        mutable_parent(directory)
        try:
            os.mkdir(TRASH, 0o700, dir_fd=directory)
        except FileExistsError:
            pass
    with fd(os.open(TRASH, DIR, dir_fd=directory)) as holding:
        info = os.fstat(holding)
        if info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise PermissionError('Trash exists but is not owned and private for this OS account.')
        yield holding


def _recoverable(directory, entry, expected, content=None, original=None):
    name(entry)
    mutable_parent(directory)
    if not (is_regular(expected) or is_directory(expected)):
        raise ValueError('Only ordinary files and folders can be moved to Trash.')
    if content is not None and (not is_regular(expected) or expected.st_size > EDIT or len(content) > EDIT):
        raise ValueError('Editing is limited to ordinary text files up to 64 KiB.')
    check_identity(inspect(directory, entry), expected)
    token = uuid.uuid4().hex
    with _trash(directory, True) as holding:
        os.mkdir(token, 0o700, dir_fd=holding)
        # Never recursively remove a recovery slot after an attempted commit. An
        # interrupt can land after the kernel rename but before Python returns.
        # An uncommitted slot is ignored because its recorded inode is absent.
        with fd(os.open(token, DIR, dir_fd=holding)) as slot:
            record = f'{expected.st_dev}:{expected.st_ino}\n'.encode() + os.fsencode(entry)
            _write_new(slot, RECOVERY_RECORD, record)
            if content is not None:
                if expected.st_uid != os.geteuid() or expected.st_mode & 0o7000:
                    raise PermissionError('Editing requires a file owned by this OS account without special mode bits.')
                if not os.access(entry, os.W_OK, dir_fd=directory, effective_ids=True, follow_symlinks=False):
                    raise PermissionError('This text file is not writable for your OS account.')
                with file_for_read(directory, entry, expected) as existing:
                    if os.listxattr(existing.fileno()):
                        raise ValueError('Editing files with ACLs or extended metadata is not supported.')
                _write_new(slot, RECOVERY_ENTRY, content)
                with fd(os.open(RECOVERY_ENTRY, READ, dir_fd=slot)) as edited:
                    if os.fstat(edited).st_gid != expected.st_gid:
                        os.fchown(edited, -1, expected.st_gid)
                    os.fchmod(edited, stat.S_IMODE(expected.st_mode))
                    os.fsync(edited)
            if content is None:
                check_identity(inspect(directory, entry), expected)
            elif edit_bytes(directory, entry, expected) != original:
                raise ValueError('The file bytes changed since the editor opened.')
            flags = RENAME_NOREPLACE if content is None else RENAME_EXCHANGE
            _rename(directory, entry, slot, RECOVERY_ENTRY, flags)
    return token


def trash(directory, entry, expected):
    return _recoverable(directory, entry, expected)


def edit_bytes(directory, entry, expected):
    if expected.st_size > EDIT:
        raise ValueError('Editing is limited to text files up to 64 KiB.')
    with file_for_read(directory, entry, expected) as stream:
        original = stream.read(EDIT + 1)
        check_identity(os.fstat(stream.fileno()), expected)
    check_identity(inspect(directory, entry), expected)
    if len(original) > EDIT:
        raise ValueError('Editing is limited to text files up to 64 KiB.')
    return original


def read_edit_text(directory, entry, expected):
    original = edit_bytes(directory, entry, expected)
    return (*decode_text(original), original)


def replace_text(directory, entry, expected, content, *, original):
    if len(content) > EDIT or len(original) > EDIT:
        raise ValueError('Editing is limited to text files up to 64 KiB.')
    if edit_bytes(directory, entry, expected) != original:
        raise ValueError('The file bytes changed since the editor opened.')
    _, before_encoding = decode_text(original)
    _, edited_encoding = decode_text(content)
    if edited_encoding != before_encoding:
        raise ValueError('Replacement must keep the original text encoding and byte-order mark.')
    return _recoverable(directory, entry, expected, content, original)


def _slot_entry(slot):
    record, overflow = read(slot, RECOVERY_RECORD, 4096)
    marker, separator, original_name = record.partition(b'\n')
    info = inspect(slot, RECOVERY_ENTRY)
    if (overflow or not separator or marker != f'{info.st_dev}:{info.st_ino}'.encode()
            or not (is_regular(info) or is_directory(info))):
        raise ValueError('This recovery item is incomplete or invalid.')
    return name(os.fsdecode(original_name))


def list_trash(directory):
    result = []
    try:
        with _trash(directory) as holding:
            tokens, extra = entries(holding, 200)
            for token in tokens:
                if not SAFE_TOKEN.fullmatch(token):
                    continue
                try:
                    with fd(os.open(token, DIR, dir_fd=holding)) as slot:
                        result.append((token, _slot_entry(slot)))
                except (OSError, ValueError):
                    extra = True
    except FileNotFoundError:
        return [], False
    return result, extra


def restore(directory, token, new_name=None):
    if not SAFE_TOKEN.fullmatch(token):
        raise ValueError('Select a recovery ID from the Trash listing.')
    mutable_parent(directory)
    with _trash(directory) as holding:
        with fd(os.open(token, DIR, dir_fd=holding)) as slot:
            original = _slot_entry(slot)
            entry = original if new_name is None else name(new_name)
            _rename(slot, RECOVERY_ENTRY, directory, entry, RENAME_NOREPLACE)
            os.unlink(RECOVERY_RECORD, dir_fd=slot)
        os.rmdir(token, dir_fd=holding)
    return entry
