/*
 * koda-desk stdio
 * koda-desk listen <socket> <token file>
 * koda-desk connect <socket> <token file>
 *
 * Moves the pointer and presses the keys of a person who is logged in at this computer, for an
 * agent of Koda that works on it (L23 §5.11). With `stdio` it serves whoever started it, which is
 * SSH for a host without a Core. With `listen` it serves the Core of the host over a socket that
 * only this user can open, and only to a peer that knows the token of this start. `connect` is such
 * a peer, for whoever has only pipes.
 *
 * DISPLAY and XAUTHORITY name the session. Every key and button goes up when the peer goes.
 */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <unistd.h>

#include "../../common/selftest.h"
#include "../desk.h"
#include "../posix/socket.h"
#include "view.h"

/* A display for each peer, so that a server that restarted is found again. */
static int serve_peer(int in, int out) {
  struct view v;
  struct peer p = {in, out};
  memset(&v, 0, sizeof v);
  const char *display = getenv("DISPLAY");
  const char *authority = getenv("XAUTHORITY");
  char own[4096];
  const char *home = getenv("HOME");
  if (authority == NULL && home != NULL &&
      snprintf(own, sizeof own, "%s/.Xauthority", home) < (int)sizeof own)
    authority = own;
  bool there = display != NULL && x11_open(&v.x, display, authority);
  bool served = serve(there ? &v : NULL, &p);
  x11_close(&v.x);
  return served ? 0 : NO_DISPLAY;
}

int helper(int count, char **args) {
  if (count == 2 && strcmp(args[1], "selftest") == 0) return selftest("koda-desk", "");
  if (!platform_start() || !desk_signals()) return WRONG_USE;
  if (count >= 2 && count <= 4 && strcmp(args[1], "stdio") == 0) {
    /* The Core of a host gives no program these two names in its environment. */
    if (count > 2 && setenv("DISPLAY", args[2], 1) != 0) return WRONG_USE;
    if (count > 2 && unsetenv("XAUTHORITY") != 0) return WRONG_USE;
    if (count > 3 && setenv("XAUTHORITY", args[3], 1) != 0) return WRONG_USE;
    return desk_no_wait(STDIN_FILENO) ? serve_peer(STDIN_FILENO, STDOUT_FILENO) : WRONG_USE;
  }
  if (count == 4 && strcmp(args[1], "connect") == 0) return desk_connect(args[2], args[3]);
  if (count == 4 && strcmp(args[1], "listen") == 0) {
    /* The Core that started it is the only one that knows the token. */
    pid_t parent = getppid();
    if (prctl(PR_SET_PDEATHSIG, SIGTERM) != 0 || getppid() != parent) return WRONG_USE;
    return desk_listen(args[2], args[3], serve_peer);
  }
  return WRONG_USE;
}
