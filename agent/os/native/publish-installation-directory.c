/*
 * Linux OPS-704 publication primitive. No configured command calls it.
 * FD 3 and FD 4 are separate, operator-owned directories on one filesystem.
 * FD 5 pins the checked staging directory in FD 3. The trusted caller must
 * have checked and synced its allowed contents and fenced all other writers.
 * The only commit is .agent-os-installation-staged -> installation, no replace.
 * Exit 6 means rename committed but directory sync did not finish: preserve
 * the destination and verify/reconcile it, rather than repeat or delete it.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/fs.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef SYS_renameat2
#error Linux renameat2 headers are required to build this boundary
#endif

#define STAGE_PARENT_FD 3
#define TARGET_PARENT_FD 4
#define STAGE_FD 5
static const char stage_name[] = ".agent-os-installation-staged";
static const char final_name[] = "installation";

enum result { DONE = 0, OCCUPIED = 3, REFUSED = 4, UNSUPPORTED = 5, RECONCILE = 6 };

static int private_directory(const struct stat *entry) {
    return S_ISDIR(entry->st_mode) && entry->st_uid == geteuid() && !(entry->st_mode & 0077);
}

static int same_directory(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino;
}

int main(int argc, char **argv) {
    (void)argv;
    struct stat from, to, pinned, found;
    if (argc != 1 || fstat(STAGE_PARENT_FD, &from) || fstat(TARGET_PARENT_FD, &to) || fstat(STAGE_FD, &pinned) ||
        !private_directory(&from) || !private_directory(&to) || !private_directory(&pinned) ||
        from.st_dev != to.st_dev || pinned.st_dev != to.st_dev ||
        same_directory(&from, &to) || same_directory(&from, &pinned) || same_directory(&to, &pinned)) return REFUSED;
    if (fstatat(STAGE_PARENT_FD, stage_name, &found, AT_SYMLINK_NOFOLLOW) || !private_directory(&found) ||
        !same_directory(&found, &pinned)) return REFUSED;
    /* A staging fd is not a writer fence; the caller must prevent another
     * process from changing either parent throughout this operation. */
    if (fsync(STAGE_FD) || fsync(STAGE_PARENT_FD) || fsync(TARGET_PARENT_FD)) return REFUSED;
    if (syscall(SYS_renameat2, STAGE_PARENT_FD, stage_name, TARGET_PARENT_FD, final_name, RENAME_NOREPLACE)) {
        if (errno == EEXIST || errno == ENOTEMPTY) return OCCUPIED;
        if (errno == ENOSYS || errno == EINVAL || errno == EOPNOTSUPP) return UNSUPPORTED;
        return REFUSED;
    }
    int dest_sync = fsync(TARGET_PARENT_FD), source_sync = fsync(STAGE_PARENT_FD);
    if (dest_sync || source_sync) return RECONCILE;
    return DONE;
}
