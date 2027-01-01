/*
 * koda-desk stdio
 * koda-desk join <pipe>
 * koda-desk bridge <pipe>
 * koda-desk session
 *
 * Moves the pointer and presses the keys of a person who is logged in at this computer, for an
 * agent of Koda that works on it (L23 §5.11). `stdio` serves whoever started it in that session. A
 * Core that SSH started has no desktop: it lives in session 0. So it starts `bridge`, which makes
 * `\\.\pipe\koda-<pipe>` for this user alone, and a scheduled task of the same user starts `join` in
 * the session of the person (L24b §5.30). `join` serves the one that made the pipe, and each of the
 * two goes on only with this same program at the other end. `session` says whether a person is there at all.
 *
 * It is a program of the graphical kind, so that no window of a console opens in front of the person.
 */
#include <stdio.h>
#include <string.h>

#include "../../common/selftest.h"
#include "../desk.h"
#include "view.h"

enum { WRONG_USE = 64, NO_DISPLAY = 69, NO_PIPE = 73 };
enum { SAY_MS = 5000 };

volatile sig_atomic_t desk_ended = 0;

/* A session for each peer, so that one that was locked before is found again. */
static int serve_peer(HANDLE in, HANDLE out) {
  static struct view v;
  static struct peer p;
  if (!peer_open(&p, in, out)) return WRONG_USE;
  bool there = view_open(&v);
  bool served = serve(there ? &v : NULL, &p);
  view_close(&v);
  peer_close(&p);
  wipe(p.part, sizeof p.part);
  return served ? 0 : NO_DISPLAY;
}

static int join(const char *name) {
  HANDLE pipe = bridge_join(name);
  if (pipe == INVALID_HANDLE_VALUE) return NO_PIPE;
  int code = serve_peer(pipe, pipe);
  (void)CloseHandle(pipe);
  return code;
}

static int say_session(void) {
  static const char *const WORDS[] = {[NOBODY] = "none", [LOCKED] = "locked", [PRESENT] = "active"};
  char line[256];
  char user[190];
  if (!own_sid(user, sizeof user)) return 1;
  int len = snprintf(line, sizeof line, "{\"session\":\"%s\",\"user\":\"%s\"}\n", WORDS[presence_of_user()], user);
  return output_write(line, (size_t)len, now_ms() + SAY_MS) ? 0 : 1;
}

int helper(int count, char **args) {
  if (count == 2 && strcmp(args[1], "selftest") == 0) return selftest("koda-desk", "");
  if (count == 2 && strcmp(args[1], "session") == 0) return platform_start() ? say_session() : WRONG_USE;
  /* Pixels of each screen as they are. Without it Windows makes places and pictures smaller. */
  (void)SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (count == 2 && strcmp(args[1], "stdio") == 0)
    return platform_start() ? serve_peer(GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE))
                            : WRONG_USE;
  /* A scheduled task gives a program of this kind no streams at all, and it needs none. */
  if (count == 3 && strcmp(args[1], "join") == 0) return join(args[2]);
  if (count == 3 && strcmp(args[1], "bridge") == 0) return platform_start() ? bridge_run(args[2]) : WRONG_USE;
  return WRONG_USE;
}
