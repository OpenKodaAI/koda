/*
 * Work beside the reader of `koda-hook mcp` (L05 §5.6, R5851): a thread for each call, two locks,
 * and a connection that another thread can end.
 */
#ifndef KODA_ASIDE_H
#define KODA_ASIDE_H

#include <stdbool.h>

#include "../common/platform.h"

/** `CALLS` guards what the calls share. `OUTPUT` keeps the lines on standard output whole. */
enum aside_lock { ASIDE_CALLS, ASIDE_OUTPUT, ASIDE_LOCKS };

void aside_take(enum aside_lock which);
void aside_give(enum aside_lock which);
/** Gives `ASIDE_CALLS` back until `aside_wake`, and takes it again. */
void aside_wait(void);
void aside_wake(void);
/** Runs `job` on a thread that nobody joins. */
bool aside_run(void (*job)(void *), void *with);
/** Ends the program at once, whatever the other threads do. */
void aside_leave(int code);

/** The connection of one call. Start it with `NO_SOCKET` and `false`. */
struct line {
  sock to;
  bool cut;
};

/** False when the call was given up before its connection was there. */
bool line_open(struct line *l, sock to);
void line_close(struct line *l);
/** Ends what waits on the connection. The thread of the call still closes it. Hold `ASIDE_CALLS`. */
void line_cut(struct line *l);
bool line_was_cut(struct line *l);

#endif
