#include "tree.h"

#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#include "../common/platform.h"

#ifdef __linux__
#include <sys/prctl.h>

/* The fields after the name, which can hold spaces and parentheses: state, parent, group, … */
static bool facts(const char *pid, char *text, size_t size, const char **fields) {
  char path[64];
  int len = snprintf(path, sizeof path, "/proc/%s/stat", pid);
  if (len < 0 || (size_t)len >= sizeof path) return false;
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd == -1) return false;
  ssize_t got = read(fd, text, size - 1);
  (void)close(fd);
  if (got <= 0) return false;
  text[got] = '\0';
  const char *name = strrchr(text, ')');
  if (name == NULL || name[1] != ' ') return false;
  *fields = name + 2;
  return true;
}

void tree_adopt(void) { (void)prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0); }

bool tree_started(pid_t pid, int64_t *at) {
  char name[32];
  char text[4096];
  const char *field;
  (void)snprintf(name, sizeof name, "%ld", (long)pid);
  if (!facts(name, text, sizeof text, &field)) return false;
  /* The state is field 3 and the start is field 22. */
  for (int i = 3; i < 22; i++) {
    field = strchr(field, ' ');
    if (field == NULL) return false;
    field++;
  }
  *at = strtoll(field, NULL, 10);
  return isdigit((unsigned char)*field) != 0;
}

/* Kills each process whose parent is this one. A child of a killed one comes here next. */
static bool kill_rest(pid_t session) {
  DIR *all = opendir("/proc");
  struct dirent *entry;
  char text[4096];
  const char *field;
  bool found = false;
  (void)session;
  while (all != NULL && (entry = readdir(all)) != NULL) {
    if (!isdigit((unsigned char)entry->d_name[0]) || !facts(entry->d_name, text, sizeof text, &field))
      continue;
    if (field[0] != 'Z' && strtol(field + 2, NULL, 10) == (long)getpid())
      found = kill((pid_t)strtol(entry->d_name, NULL, 10), SIGKILL) == 0 || found;
  }
  if (all != NULL) (void)closedir(all);
  return found;
}
#else
#include <sys/sysctl.h>

void tree_adopt(void) {}

bool tree_started(pid_t pid, int64_t *at) {
  int name[4] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, pid};
  struct kinfo_proc info;
  size_t size = sizeof info;
  if (sysctl(name, 4, &info, &size, NULL, 0) != 0 || size == 0) return false;
  *at = (int64_t)info.kp_proc.p_starttime.tv_sec;
  return true;
}

/* Kills each process of the session. An interactive shell gives its jobs groups of their own, and
 * launchd becomes their parent when the shell is gone. */
static bool kill_rest(pid_t session) {
  int name[3] = {CTL_KERN, KERN_PROC, KERN_PROC_ALL};
  size_t size = 0;
  bool found = false;
  if (session <= 0 || sysctl(name, 3, NULL, &size, NULL, 0) != 0) return false;
  /* Some more, for what starts between the two questions. */
  size += size / 4;
  struct kinfo_proc *all = malloc(size);
  if (all != NULL && sysctl(name, 3, all, &size, NULL, 0) == 0)
    for (size_t i = 0; i < size / sizeof *all; i++) {
      pid_t pid = all[i].kp_proc.p_pid;
      if (pid > 1 && pid != getpid() && pid != getppid() && all[i].kp_proc.p_stat != SZOMB &&
          getsid(pid) == session)
        found = kill(pid, SIGKILL) == 0 || found;
    }
  free(all);
  return found;
}
#endif

void tree_end(pid_t leader, pid_t session) {
  int64_t deadline = now_ms() + 2000;
  (void)kill(-leader, SIGKILL);
  (void)kill(leader, SIGKILL);
  (void)kill_rest(session);
  /* The leader first, so the last thing with its number is gone when the others are counted. */
  while (waitpid(leader, NULL, 0) == -1 && errno == EINTR) {
  }
  while (now_ms() < deadline) {
    pid_t done = waitpid(-1, NULL, WNOHANG);
    bool nobody = done == -1 && errno == ECHILD;
    if (done > 0) continue;
    if (!kill_rest(session) && nobody) return;
    (void)usleep(5000);
  }
}
