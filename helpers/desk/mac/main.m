/*
 * koda-desk stdio
 * koda-desk listen <socket> <token file>
 * koda-desk connect <socket> <token file>
 *
 * The app that has the permissions of a person for their screen and their keyboard, for an agent of
 * Koda that works on this Mac (L23 §5.11). `launchd` starts it with `listen`, so that macOS counts
 * the permissions for this app and never for the Core. `connect` is what the Core starts.
 *
 * Every key and button goes up when the peer goes.
 */
#import "view.h"

#include <CoreGraphics/CoreGraphics.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "../../common/selftest.h"
#include "../desk.h"
#include "../posix/socket.h"

static int serve_peer(int in, int out) {
  struct view v;
  struct peer p = {in, out};
  bool there = view_open(&v, in);
  bool served = serve(there ? &v : NULL, &p);
  if (there) view_close(&v);
  return served ? 0 : NO_DISPLAY;
}

/* What a person has to allow first. It asks for nothing. */
static int test_itself(void) {
  char more[128];
  static const char *const SAYS[] = {"permission_required", "granted"};
  (void)snprintf(more, sizeof more, ",\"screen\":\"%s\",\"accessibility\":\"%s\"",
                 SAYS[strcmp(view_permission(NULL, true), "granted") == 0],
                 SAYS[strcmp(view_permission(NULL, false), "granted") == 0]);
  return selftest("koda-desk", more);
}

int helper(int count, char **args) {
  if (count == 2 && strcmp(args[1], "selftest") == 0) return test_itself();
  if (!platform_start() || !desk_signals()) return WRONG_USE;
  if (count == 2 && strcmp(args[1], "stdio") == 0)
    return desk_no_wait(STDIN_FILENO) ? serve_peer(STDIN_FILENO, STDOUT_FILENO) : WRONG_USE;
  if (count == 4 && strcmp(args[1], "listen") == 0) return desk_listen(args[2], args[3], serve_peer);
  if (count == 4 && strcmp(args[1], "connect") == 0) return desk_connect(args[2], args[3]);
  return WRONG_USE;
}
