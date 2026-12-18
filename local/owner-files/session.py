"""Common startup requirements for the explicitly launched local companion."""
import os
import sys


def require_owner_session():
    if sys.argv[1:] != ['--enable-owner-files']:
        return 'Off by default. Use --enable-owner-files to opt in for this local session.'
    return local_owner_error()


def local_owner_error():
    if sys.platform != 'linux' or sys.version_info < (3, 10):
        return 'This preview requires Linux and Python 3.10 or newer.'
    if os.getuid() == 0 or os.getuid() != os.geteuid() or os.getgid() != os.getegid():
        return 'Run as your regular OS account, never with sudo or as root.'
    if any(key in os.environ for key in ('SSH_CONNECTION', 'SSH_TTY', 'SSH_CLIENT')):
        return 'SSH sessions are not supported.'
    return None
