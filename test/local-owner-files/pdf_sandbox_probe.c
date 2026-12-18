/* Fixed benign process for checking the real renderer sandbox. */
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <unistd.h>

static int bound(int resource, rlim_t desired) {
    struct rlimit result;
    return !getrlimit(resource, &result) && result.rlim_max == desired && result.rlim_cur == desired;
}

int main(void) {
    char header[16], sentinel[256];
    if (!fgets(header, sizeof header, stdin) || strcmp(header, "%PDF-fixture\n") || !fgets(sentinel, sizeof sentinel, stdin)) return 1;
    sentinel[strcspn(sentinel, "\n")] = '\0';
    if (getenv("HOME") || getenv("DISPLAY") || getenv("AGENT_OS_PDF_TEST_MARKER")) return 2;
    if (open(sentinel, O_RDONLY) != -1 || errno != ENOENT) return 3;
    if (open("/proc/self/status", O_RDONLY) != -1 || errno != ENOENT) return 4;
    if (open("/new-file", O_WRONLY | O_CREAT, 0600) != -1 || (errno != EROFS && errno != EACCES)) return 5;
    if (socket(AF_INET, SOCK_STREAM, 0) != -1 || errno != ENOSYS) return 6;
    if (fork() != -1 || errno != ENOSYS) return 7;
    if (!bound(RLIMIT_CORE, 0) || !bound(RLIMIT_CPU, 3) || !bound(RLIMIT_AS, 402653184) || !bound(RLIMIT_FSIZE, 3145792)) return 8;
    for (int fd = 3; fd < 64; fd++) if (fcntl(fd, F_GETFD) != -1 || errno != EBADF) return 9;
    if (fwrite("P6\n1 1\n255\n\x01\x02\x03", 1, 14, stdout) != 14) return 10;
    return 0;
}
