/* Fixture-only linker wrapper. The native publisher's source is unchanged.
 * Fail one specific fsync or stop the child at the first post-rename fsync.
 * All other calls reach the actual filesystem. Never link into a release. */
#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <unistd.h>

#if CUT < 1 || CUT > 4
#error A fixed test cut is required
#endif

extern int __real_fsync(int fd);

int __wrap_fsync(int fd) {
    static unsigned int call;
    static const int order[] = {5, 3, 4, 4, 3};
    unsigned int i = call++;
    if (i >= sizeof order / sizeof order[0] || fd != order[i]) _Exit(90);
    if ((CUT == 1 && i == 2) || (CUT == 2 && i == 3) || (CUT == 3 && i == 3) || (CUT == 4 && i == 4)) {
        if (write(STDOUT_FILENO, "cut\n", 4) != 4) _Exit(92);
        if (CUT == 2) {
            raise(SIGKILL);
            _Exit(91);
        }
        errno = EIO;
        return -1;
    }
    if (CUT == 3 && i == 4 && write(STDOUT_FILENO, "source-sync\n", 12) != 12) _Exit(93);
    return __real_fsync(fd);
}
