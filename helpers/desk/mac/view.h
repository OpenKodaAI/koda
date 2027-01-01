/* The screen of a person at a Mac, behind the interface of `../view.h`. All of it is on one thread. */
#ifndef KODA_DESK_MAC_VIEW_H
#define KODA_DESK_MAC_VIEW_H

#include "../posix/peer.h"
#include "../view.h"

enum { BUTTONS_KNOWN = 3 };

struct view {
  /** The person can see the screen: it is not locked, and it does not sleep. */
  bool reachable;
  bool displays_changed;
  bool stop_pressed;
  int64_t looked_at;
  /** What Koda holds. */
  bool pressed[BUTTONS_KNOWN + 1];
  uint64_t flags;
};

/** `in` is where the peer speaks. False: nobody is at the screen. */
bool view_open(struct view *v, int in);
void view_close(struct view *v);

/** This user is logged in at the screen of this computer, and it is neither locked nor asleep. */
bool person_here(void);
/** Somebody pressed Stop, by the pointer or by the keys. */
void view_stop(void);

#endif
