/*
 * APP-305 Linux root reader. Not a standalone authority or launcher.
 * Invoke only with an already verified, private app-root descriptor at fd 3
 * and one logical label. No package code, path argument, shell, or network.
 * Exit 0 = entire bounded reply; 3 = absent; 4 = withheld; 5 = unsupported.
 * Discard every output from a child that did not exit successfully.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/magic.h>
#include <linux/openat2.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/vfs.h>
#include <unistd.h>

#ifndef SYS_openat2
#error Linux openat2 headers are required to build this boundary
#endif

#define APP_ROOT_FD 3
#define READ_LIMIT (64U * 1024U)

enum result { DONE = 0, ABSENT = 3, WITHHELD = 4, UNSUPPORTED = 5 };

static int lower(char c) { return c >= 'a' && c <= 'z'; }
static int digit(char c) { return c >= '0' && c <= '9'; }

static int logical_label(const char *s) {
    size_t base = 0, extension = 0;
    if (!lower(*s)) return 0;
    for (; *s && *s != '.'; ++s) {
        if (!(lower(*s) || digit(*s) || *s == '-' || *s == '_') || ++base > 48) return 0;
    }
    if (!*s) return 1;
    for (++s; *s; ++s) {
        if (!(lower(*s) || digit(*s)) || ++extension > 12) return 0;
    }
    return extension > 0;
}

static int same_file(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino && a->st_size == b->st_size &&
        a->st_mode == b->st_mode && a->st_uid == b->st_uid && a->st_nlink == b->st_nlink &&
        a->st_ctim.tv_sec == b->st_ctim.tv_sec && a->st_ctim.tv_nsec == b->st_ctim.tv_nsec &&
        a->st_mtim.tv_sec == b->st_mtim.tv_sec && a->st_mtim.tv_nsec == b->st_mtim.tv_nsec;
}

static int open_checked(const char *label) {
    const struct open_how how = { .flags = O_PATH | O_CLOEXEC,
        .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS | RESOLVE_NO_XDEV };
    return (int)syscall(SYS_openat2, APP_ROOT_FD, label, &how, sizeof(how));
}

static int reopen_regular(int descriptor) {
    struct statfs proc_info;
    int proc = open("/proc/self/fd", O_PATH | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
    if (proc < 0 || fstatfs(proc, &proc_info) || (unsigned long)proc_info.f_type != PROC_SUPER_MAGIC) {
        if (proc >= 0) close(proc);
        return -1;
    }
    char fd_name[32];
    int length = snprintf(fd_name, sizeof(fd_name), "%d", descriptor);
    int file = length > 0 && (size_t)length < sizeof(fd_name) ? openat(proc, fd_name, O_RDONLY | O_CLOEXEC | O_NONBLOCK) : -1;
    close(proc);
    return file;
}

static int write_reply(const unsigned char *bytes, size_t length) {
    size_t offset = 0;
    while (offset < length) {
        ssize_t put = write(STDOUT_FILENO, bytes + offset, length - offset);
        if (put < 0 && errno == EINTR) continue;
        if (put <= 0) return WITHHELD;
        offset += (size_t)put;
    }
    return DONE;
}

int main(int argc, char **argv) {
    struct stat root, selected, opened, after;
    if (argc != 2 || !logical_label(argv[1]) || fstat(APP_ROOT_FD, &root) || !S_ISDIR(root.st_mode) || (root.st_mode & 0077)) return WITHHELD;
    int chosen = open_checked(argv[1]);
    if (chosen < 0) {
        if (errno == ENOENT) return ABSENT;
        if (errno == ENOSYS || errno == EINVAL) return UNSUPPORTED;
        return WITHHELD;
    }
    int result = WITHHELD, file = -1;
    unsigned char bytes[READ_LIMIT + 1];
    if (fstat(chosen, &selected) || !S_ISREG(selected.st_mode) || selected.st_uid != root.st_uid ||
        selected.st_dev != root.st_dev || selected.st_nlink != 1 || (selected.st_mode & 0077) ||
        selected.st_size < 0 || (unsigned long)selected.st_size > READ_LIMIT) goto finish;
    /* O_PATH above cannot activate a device or FIFO. Only reopen the same
     * selected regular inode through a genuine procfs fd directory. */
    file = reopen_regular(chosen);
    if (file < 0 || fstat(file, &opened) || !same_file(&selected, &opened)) goto finish;
    size_t length = 0;
    while (length < sizeof(bytes)) {
        ssize_t n = read(file, bytes + length, sizeof(bytes) - length);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) goto finish;
        if (!n) break;
        length += (size_t)n;
    }
    if (length != (size_t)opened.st_size || fstat(file, &after) || !same_file(&opened, &after)) goto finish;
    result = write_reply(bytes, length);
finish:
    if (file >= 0) close(file);
    close(chosen);
    return result;
}
