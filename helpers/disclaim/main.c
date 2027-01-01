/*
 * koda-disclaim <program> [argument ...]
 *
 * Becomes <program> as a process that answers for itself (L23 §5.11). macOS asks a person for the
 * screen, the keyboard or a folder on behalf of the process that is responsible for the one that
 * wants it, and a child has the responsible process of its parent. The Core of a host starts each of
 * its children through this program, so that none of them gets what somebody allowed to the Core.
 *
 * A caller that cannot put a program before the arguments names it in KODA_DISCLAIM_RUN. The other
 * program does not see that name.
 *
 * It uses the spawn of the system with "replace this process", so the number of the process, its
 * group, its files and its signals stay as they are. Its own failures have the exit codes of a
 * shell: 126 for a program that cannot start and 127 for one that is not there.
 */
#include <errno.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

/* Not in a header of the system. Chromium, LLDB and Qt call it for the same reason. */
extern int responsibility_spawnattrs_setdisclaim(posix_spawnattr_t *attrs, int disclaim)
    __attribute__((weak_import));
extern pid_t responsibility_get_pid_responsible_for_pid(pid_t pid) __attribute__((weak_import));

extern char **environ;

enum { WRONG_USE = 64, NOT_HERE = 69, CANNOT_START = 126, NOT_FOUND = 127 };

static const char NAME[] = "KODA_DISCLAIM_RUN";

/* Whether this process answers for itself. A test starts it through itself to see the difference. */
static int selftest(void) {
  if (responsibility_spawnattrs_setdisclaim == NULL ||
      responsibility_get_pid_responsible_for_pid == NULL)
    return NOT_HERE;
  bool own = responsibility_get_pid_responsible_for_pid(getpid()) == getpid();
  int put = printf("{\"helper\":\"koda-disclaim\",\"protocol\":1,\"own\":%s}\n",
                   own ? "true" : "false");
  return put > 0 && fflush(stdout) == 0 ? 0 : 1;
}

/* Comes back only when it could not. A child that would keep the grants of the Core never starts. */
static int become(const char *program, char **args) {
  posix_spawnattr_t how;
  if (responsibility_spawnattrs_setdisclaim == NULL) return NOT_HERE;
  int failed = posix_spawnattr_init(&how);
  if (failed == 0) failed = posix_spawnattr_setflags(&how, POSIX_SPAWN_SETEXEC);
  if (failed == 0) failed = responsibility_spawnattrs_setdisclaim(&how, 1);
  /* Looks in PATH, like the call that this program stands in for. */
  if (failed == 0) failed = posix_spawnp(NULL, program, NULL, &how, args, environ);
  return failed == ENOENT ? NOT_FOUND : CANNOT_START;
}

int main(int count, char **args) {
  const char *named = getenv(NAME);
  if (named != NULL && *named != '\0' && count > 0) {
    char *program = strdup(named);
    if (program == NULL || unsetenv(NAME) != 0) return CANNOT_START;
    args[0] = program;
    return become(program, args);
  }
  if (count < 2 || *args[1] == '\0') return WRONG_USE;
  if (count == 2 && strcmp(args[1], "selftest") == 0) return selftest();
  return become(args[1], args + 1);
}
