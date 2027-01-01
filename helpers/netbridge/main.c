/*
 * koda-netbridge <port> <socket> -- <program> [arguments]
 *
 * Runs the program inside a sandbox that has no network and gives it one way out: a loopback port
 * that leads to a Unix socket, behind which the egress proxy of the desktop answers (L24b §5.7).
 * It ends with the program and with its code. Before the program started, 125 says that the way out
 * could not be made and 127 that there is no such program, as `env` and shells do.
 */
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#include "../common/platform.h"
#include "../common/selftest.h"
#include "relay.h"

enum { NO_WAY_OUT = 125, NOT_STARTED = 126, NOT_FOUND = 127 };

static void woken(int signal_number) { (void)signal_number; }

static bool port_number(const char *text, uint16_t *out) {
  char *end;
  if (text[0] < '1' || text[0] > '9' || strlen(text) > 5) return false;
  long value = strtol(text, &end, 10);
  *out = (uint16_t)value;
  return *end == '\0' && value <= 65535;
}

static int listen_on(uint16_t port) {
  struct sockaddr_in at;
  int on = 1;
  memset(&at, 0, sizeof at);
  at.sin_family = AF_INET;
  at.sin_port = htons(port);
  at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
  if (fd != -1 && setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on) == 0 &&
      bind(fd, (const struct sockaddr *)&at, sizeof at) == 0 && listen(fd, 128) == 0)
    return fd;
  if (fd != -1) (void)close(fd);
  return -1;
}

/* Two descriptors for each connection. The others are the standard ones, the listener and spares. */
static size_t link_limit(void) {
  struct rlimit files;
  if (getrlimit(RLIMIT_NOFILE, &files) != 0 || files.rlim_cur < 32) return 0;
  return files.rlim_cur - 16 >= 2 * LINKS ? LINKS : (size_t)(files.rlim_cur - 16) / 2;
}

static pid_t begin(char **program, const sigset_t *before) {
  pid_t parent = getpid();
  pid_t child = fork();
  if (child != 0) return child;
  /* Without the bridge the program has no way out, so it does not outlive it. */
  if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0 || getppid() != parent) _exit(NO_WAY_OUT);
  for (int s = 1; s < NSIG; s++)
    if (s != SIGKILL && s != SIGSTOP) (void)signal(s, SIG_DFL);
  if (sigprocmask(SIG_SETMASK, before, NULL) != 0) _exit(NO_WAY_OUT);
  (void)execvp(program[0], program);
  int code = errno == ENOENT ? NOT_FOUND : NOT_STARTED;
  (void)fprintf(stderr, "koda-netbridge: %s: %s\n", program[0], strerror(errno));
  _exit(code);
}

/* True when the program ended. Other processes can be handed to this one, and they do not count. */
static bool finished(pid_t child, int *code) {
  int status;
  pid_t one;
  bool done = false;
  while ((one = waitpid(-1, &status, WNOHANG)) > 0)
    if (one == child && (WIFEXITED(status) || WIFSIGNALED(status))) {
      *code = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
      done = true;
    }
  return done;
}

static int carry(struct relay *r, pid_t child, const sigset_t *waiting) {
  static struct pollfd set[2 * LINKS + 1];
  int code = NO_WAY_OUT;
  while (!finished(child, &code)) {
    nfds_t count = relay_watch(r, set);
    int n = ppoll(set, count, NULL, waiting);
    if (n > 0) relay_step(r, set, count);
    else if (n < 0 && errno != EINTR) return NO_WAY_OUT;
  }
  return code;
}

int helper(int count, char **args) {
  static struct relay r;
  struct sockaddr_un room;
  struct sigaction wake;
  sigset_t child_ended;
  sigset_t before;
  uint16_t port;
  if (count == 2 && strcmp(args[1], "selftest") == 0) return selftest("koda-netbridge", "");
  if (count < 5 || !port_number(args[1], &port) || !absolute_path(args[2]) ||
      strlen(args[2]) >= sizeof room.sun_path || strcmp(args[3], "--") != 0 || !platform_start())
    return NO_WAY_OUT;
  /* The group gets the signals that end it. This one stays until the program is gone. */
  for (size_t i = 0; i < 3; i++) (void)signal((const int[]){SIGHUP, SIGINT, SIGTERM}[i], SIG_IGN);
  memset(&wake, 0, sizeof wake);
  wake.sa_handler = woken;
  (void)sigemptyset(&child_ended);
  (void)sigaddset(&child_ended, SIGCHLD);
  if (sigaction(SIGCHLD, &wake, NULL) != 0 ||
      sigprocmask(SIG_BLOCK, &child_ended, &before) != 0 || (r.limit = link_limit()) == 0 ||
      (r.listener = listen_on(port)) == -1)
    return NO_WAY_OUT;
  r.socket_path = args[2];
  pid_t child = begin(args + 4, &before);
  return child == -1 ? NO_WAY_OUT : carry(&r, child, &before);
}
