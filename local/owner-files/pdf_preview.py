"""Bounded raster-only PDF preview for local Linux x86_64.

No browser route or package capability: only a controller with already
selected bytes can call this module. Never fall back to an unsandboxed run.
"""
import ctypes
import errno
import fcntl
import os
import platform
import re
import stat
import subprocess
from contextlib import ExitStack
from dataclasses import dataclass

MAX_PDF = 4 * 1024 * 1024
MAX_SIDE = 1024
MAX_PAGE = 20
MAX_RASTER = 3 * MAX_SIDE * MAX_SIDE + 64
_MAX_INFO = 64 * 1024

_BWRAP = '/usr/bin/bwrap'
_RENDER = '/usr/bin/pdftoppm'
_INFO = '/usr/bin/pdfinfo'
_PRLIMIT = '/usr/bin/prlimit'
_LDD = '/usr/bin/ldd'
_SECCOMP = '/usr/lib/x86_64-linux-gnu/libseccomp.so.2'
_LOADER = '/lib64/ld-linux-x86-64.so.2'
_FONT_DIR = '/usr/share/fonts/truetype/dejavu'
_ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}
_LIBRARY = re.compile(r'\s*([A-Za-z0-9_.+-]+) => (/lib/x86_64-linux-gnu/[A-Za-z0-9_.+-]+) \(0x[0-9a-f]+\)\s*')
_HEADER = re.compile(rb'P6\n([1-9][0-9]{0,3}) ([1-9][0-9]{0,3})\n255\n')
_FONTS = b'''<?xml version="1.0"?><fontconfig>
<dir>/fonts</dir><cachedir>/font-cache</cachedir>
<alias><family>serif</family><prefer><family>DejaVu Serif</family></prefer></alias>
<alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>
<alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>
</fontconfig>'''
# A narrow native x86_64 allowlist for the rasterizer and dynamic loader.
# No network, process creation, mount, namespace changes, ptrace, ioctl or
# access to permission-management syscalls. execve is needed for bwrap's one
# launch; only the trusted executable, loader and dependency files exist.
_CALLS = (
    'arch_prctl', 'brk', 'clock_getres', 'clock_gettime', 'close', 'exit', 'exit_group',
    'execve', 'faccessat', 'faccessat2', 'access', 'fcntl', 'fstat', 'futex', 'getcwd',
    'getdents64', 'getegid', 'geteuid', 'getgid', 'getpid', 'getrandom', 'gettid', 'getuid',
    'lseek', 'lstat', 'madvise', 'mmap', 'mprotect', 'mremap', 'munmap', 'newfstatat',
    'openat', 'pread64', 'prlimit64', 'read', 'readlink', 'readlinkat', 'readv',
    'rseq', 'rt_sigaction', 'rt_sigprocmask', 'rt_sigreturn', 'set_robust_list',
    'set_tid_address', 'sigaltstack', 'stat', 'statx', 'sysinfo', 'uname', 'wait4', 'write', 'writev',
)


class PreviewUnavailable(ValueError):
    """The verified sandbox could not be started on this machine."""


class UnsupportedPDF(ValueError):
    """The selected PDF could not be rendered under the preview limits."""


@dataclass(frozen=True)
class Raster:
    width: int
    height: int
    rgb: bytes


def _trusted(executable):
    canonical = os.path.realpath(executable)
    if not canonical.startswith('/usr/'):
        raise PreviewUnavailable('The PDF preview requires trusted system renderer files.')
    for anchor in [canonical, *list(_parents(canonical))]:
        try:
            info = os.stat(anchor, follow_symlinks=False)
        except OSError as exc:
            raise PreviewUnavailable('The Linux PDF sandbox or renderer is not installed.') from exc
        kind = stat.S_ISREG(info.st_mode) if anchor == canonical else stat.S_ISDIR(info.st_mode)
        if not kind or info.st_uid != 0 or info.st_mode & 0o6022:
            raise PreviewUnavailable('The PDF preview requires trusted system renderer files.')
    return canonical


def _parents(path):
    path = os.path.dirname(path)
    while path != '/':
        yield path
        path = os.path.dirname(path)


def _runtime(program):
    if platform.system() != 'Linux' or platform.machine() != 'x86_64' or os.getuid() == 0 or os.geteuid() != os.getuid() or os.getegid() != os.getgid():
        raise PreviewUnavailable('PDF preview requires a supported local Linux x86_64 user session.')
    renderer, loader, helper = _trusted(program), _trusted(_LOADER), _trusted(_LDD)
    try:
        ldd = subprocess.run([helper, renderer], env=_ENV, capture_output=True, text=True, encoding='ascii', check=True, timeout=2)
    except (OSError, subprocess.SubprocessError, UnicodeError) as exc:
        raise PreviewUnavailable('The PDF renderer dependencies could not be verified.') from exc
    libraries = {}
    for line in ldd.stdout.splitlines():
        if re.fullmatch(r'\s*linux-vdso\.so\.1 \(0x[0-9a-f]+\)\s*', line) or re.fullmatch(r'\s*/lib64/ld-linux-x86-64\.so\.2 \(0x[0-9a-f]+\)\s*', line):
            continue
        match = _LIBRARY.fullmatch(line)
        if not match or match[1] in libraries:
            raise PreviewUnavailable('The PDF renderer has an unsupported system library layout.')
        libraries[match[1]] = _trusted(match[2])
    if not libraries or len(libraries) > 48:
        raise PreviewUnavailable('The PDF renderer has an unsupported system library layout.')
    binds = [(renderer, '/pdf-tool'), (loader, _LOADER)]
    binds.extend((source, '/lib/preview/' + libname) for libname, source in libraries.items())
    for family in ('DejaVuSans', 'DejaVuSerif', 'DejaVuSansMono'):
        filename = family + '.ttf'
        binds.append((_trusted(f'{_FONT_DIR}/{filename}'), '/fonts/' + filename))
    return _trusted(_PRLIMIT), _trusted(_BWRAP), binds


def _seccomp(output):
    try:
        lib = ctypes.CDLL(_trusted(_SECCOMP))
        lib.seccomp_init.argtypes = [ctypes.c_uint32]
        lib.seccomp_init.restype = ctypes.c_void_p
        lib.seccomp_release.argtypes = [ctypes.c_void_p]
        lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
        lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
        lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
        lib.seccomp_rule_add.restype = ctypes.c_int
        lib.seccomp_export_bpf.argtypes = [ctypes.c_void_p, ctypes.c_int]
        lib.seccomp_export_bpf.restype = ctypes.c_int
        context = lib.seccomp_init(0x00050000 | errno.ENOSYS)
        if not context:
            raise OSError('Could not allocate seccomp filter.')
        try:
            for name in _CALLS:
                call = lib.seccomp_syscall_resolve_name(name.encode('ascii'))
                if call < 0 or lib.seccomp_rule_add(context, 0x7fff0000, call, 0) != 0:
                    raise OSError('Could not apply a PDF sandbox filter rule.')
            if lib.seccomp_export_bpf(context, output) != 0:
                raise OSError('Could not export the PDF sandbox filter.')
        finally:
            lib.seccomp_release(context)
    except (OSError, AttributeError) as exc:
        raise PreviewUnavailable('Linux PDF preview requires the system seccomp library.') from exc
    os.lseek(output, 0, os.SEEK_SET)


def _anonymous(stack, label, data=None):
    flags = os.MFD_CLOEXEC | (os.MFD_ALLOW_SEALING if data is not None else 0)
    handle = stack.enter_context(os.fdopen(os.memfd_create(label, flags=flags), 'w+b'))
    if data is not None:
        handle.write(data)
        handle.seek(0)
        fcntl.fcntl(handle.fileno(), fcntl.F_ADD_SEALS, fcntl.F_SEAL_WRITE | fcntl.F_SEAL_GROW | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_SEAL)
    return handle


def _decode(output):
    m = _HEADER.match(output)
    if m:
        w, h = map(int, m.groups())
        if w <= MAX_SIDE and h <= MAX_SIDE and len(output) == m.end() + w * h * 3:
            return Raster(w, h, output[m.end():])
    raise UnsupportedPDF('PDF preview returned no usable page. The file may be damaged, encrypted, or out of range.')


def _validate_input(data):
    if type(data) is not bytes or not data.startswith(b'%PDF-') or len(data) > MAX_PDF:
        raise UnsupportedPDF('Choose a PDF file up to 4 MiB.')


def _run_pdf(data, program, options, limit):
    prlimit, bubblewrap, binds = _runtime(program)
    try:
        with ExitStack() as files:
            source = _anonymous(files, 'agent-os-pdf-source', data)
            output = _anonymous(files, 'agent-os-pdf-output')
            config = _anonymous(files, 'agent-os-pdf-fonts', _FONTS)
            policy = _anonymous(files, 'agent-os-pdf-filter')
            _seccomp(policy.fileno())
            cmd = [prlimit, '--cpu=3:3', '--as=402653184:402653184', f'--fsize={limit}:{limit}', '--core=0:0', '--',
                   bubblewrap, '--unshare-user', '--unshare-net', '--unshare-pid', '--unshare-ipc', '--unshare-uts',
                   '--new-session', '--die-with-parent', '--cap-drop', 'ALL', '--clearenv',
                   '--setenv', 'LC_ALL', 'C', '--setenv', 'LD_LIBRARY_PATH', '/lib/preview',
                   '--setenv', 'FONTCONFIG_FILE', '/fonts.conf', '--ro-bind-data', str(config.fileno()), '/fonts.conf']
            for host, target in binds:
                cmd.extend(('--ro-bind', host, target))
            cmd.extend(('--chdir', '/', '--remount-ro', '/', '--seccomp', str(policy.fileno()), '--', '/pdf-tool', *options, '-'))
            result = subprocess.run(cmd, stdin=source, stdout=output, stderr=subprocess.DEVNULL, env=_ENV,
                                    pass_fds=(config.fileno(), policy.fileno()), timeout=8, check=False)
            output.seek(0)
            if result.returncode != 0:
                # The shared exit channel covers failed sandbox startup, resource
                # limits and bad files. Its stderr can contain file-supplied text.
                raise UnsupportedPDF('PDF preview could not complete. The file may be damaged, password protected, or outside the preview limits, or the Linux sandbox may be unavailable.')
            result_bytes = output.read(limit + 1)
            if len(result_bytes) >= limit:
                raise UnsupportedPDF('PDF preview output reached its size limit.')
            return result_bytes
    except subprocess.TimeoutExpired as exc:
        raise UnsupportedPDF('PDF preview exceeded its time limit.') from exc
    except OSError as exc:
        raise PreviewUnavailable('Could not start the Linux PDF preview sandbox.') from exc


def render_pdf(data, page=1):
    """Render one page to inert RGB bytes. No paths, commands or fallback."""
    _validate_input(data)
    if type(page) is not int or not 1 <= page <= MAX_PAGE:
        raise UnsupportedPDF(f'Preview supports pages 1 to {MAX_PAGE}.')
    options = ('-f', str(page), '-l', str(page), '-singlefile', '-hide-annotations', '-scale-to', str(MAX_SIDE))
    return _decode(_run_pdf(data, _RENDER, options, MAX_RASTER))


def _decode_count(info):
    # Only accept one exact count line. PDF-supplied metadata might contain
    # line breaks, so duplicate count lines are ambiguous and must not win.
    lines = [line for line in info.split(b'\n') if line.startswith(b'Pages:')]
    if len(lines) != 1:
        return None
    match = re.fullmatch(rb'Pages:[ \t]+([1-9][0-9]{0,8})', lines[0])
    return int(match[1]) if match else None


def page_count(data):
    """Return only the bounded count of pages, never raw PDF metadata."""
    _validate_input(data)
    try:
        # Contextually derived UI hint only. The rasterizer still validates
        # the requested page independently, and the cap applies regardless.
        return _decode_count(_run_pdf(data, _INFO, (), _MAX_INFO))
    except (PreviewUnavailable, UnsupportedPDF):
        return None
