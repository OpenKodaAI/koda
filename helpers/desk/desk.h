/* One session: what the peer said, and what went into the screen. */
#ifndef KODA_DESK_DESK_H
#define KODA_DESK_DESK_H

#include <signal.h>

#include "../common/json.h"
#include "view.h"

enum { LINE_MAX_BYTES = 64 * 1024 };

struct desk {
  struct view *view;
  struct peer *peer;
  /** What the peer said and nobody has done yet. */
  struct bytes heard;
  /** The part of it that was looked through for a release. */
  size_t scanned;
  /** Releases that wait in there. Whatever runs now ends for them. */
  unsigned releases;
  bool portuguese;
  /** The peer has gone, or a signal ends the program. */
  bool gone;
  /** Somebody pressed Stop. Nothing goes into the screen before the next `open`. */
  bool stopped;
  /** When the last event of Koda went in, and the last one of somebody else. -1: never. */
  int64_t injected_at;
  int64_t person_at;
};

/** Set by the signals that end the program. */
extern volatile sig_atomic_t desk_ended;

/** Lets time pass and hears the screen and the peer meanwhile. False: whatever runs has to end. */
bool desk_wait(struct desk *d, int64_t ms);
bool desk_may_go_on(const struct desk *d);
/** One line for the peer. */
void desk_say(struct desk *d, const char *text);

/** Whether somebody else used the mouse or the keyboard since the last look. */
void person_look(struct desk *d);
/** `line` is a request of `DriverRequestSchema` whose places are whole numbers. */
enum outcome act(struct desk *d, struct span line, struct span op);
void release_all(struct desk *d);
bool pointer_test(struct desk *d);

/** Serves one peer until it goes. `v` null: there is no screen, and the peer hears it. */
bool serve(struct view *v, struct peer *p);

#endif
