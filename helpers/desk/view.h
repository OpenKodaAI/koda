/*
 * What `koda-desk` needs of a system: the screens, the pointer, the keys, the sign with its Stop and
 * the way to the peer. `x11/`, `win32/` and `mac/` each have all of it, and the rest of the program is
 * the same everywhere (L23 §5.11).
 */
#ifndef KODA_DESK_VIEW_H
#define KODA_DESK_VIEW_H

#include "../common/bytes.h"
#include "../common/platform.h"

enum { SCREENS_MAX = 16, SCREEN_NAME = 64 };

/** Pixels on Linux and Windows, points on macOS. A picture has `scale` pixels for each of them. */
struct screen {
  int32_t x;
  int32_t y;
  uint32_t width;
  uint32_t height;
  uint32_t scale_percent;
  bool primary;
  /** Letters, digits, `-`, `.` and `_`. */
  char name[SCREEN_NAME];
};

/** What an action answers. */
enum outcome { DONE, FAILED, SELF, UNSUPPORTED, ELEVATED };

/** The session of a person at a screen, as the system knows it. */
struct view;
/** Whoever says what to do. */
struct peer;
struct desk;

/** What came since the last look. */
struct news {
  bool peer;
  bool stop;
  bool displays;
};

/** What a peer hears where no view is: `no-display`, or `no-person` where a screen can be locked. */
const char *view_none(void);

/** Waits until something comes, and not longer than `ms`. The sign is cared for meanwhile. */
void view_wait(struct view *v, struct peer *p, int64_t ms, struct news *out);
/** The session is over for good. */
bool view_lost(const struct view *v);
/** Whether anything can go in at all. */
bool view_moves(const struct view *v);

/** What came from the peer, at most `len` bytes. 0 or less: it has gone. */
long peer_read(struct peer *p, void *into, size_t len);
bool peer_write(struct peer *p, const void *from, size_t len, int64_t deadline);

/** The number of screens. 0: nobody can see one now. */
size_t view_screens(struct view *v, struct screen out[SCREENS_MAX]);
/** Says from now on when a screen comes, goes, changes or is locked. */
void view_watch(struct view *v);
/** The picture of a screen as a QOI file. It fails while the screen is locked. */
enum outcome view_picture(struct view *v, const struct screen *of, struct bytes *file);
/** `granted`, `denied` or `unsupported`, for `screen` and for `accessibility`. */
const char *view_permission(struct view *v, bool screen);
/** Lets the system ask the person for it. */
void view_ask(struct view *v, bool screen);

bool view_pointer(struct view *v, int32_t *x, int32_t *y);
/** Whether a click may go there, or a key when `at_keys`. */
enum outcome view_target(struct view *v, bool at_keys, int32_t x, int32_t y);
void view_move(struct view *v, int32_t x, int32_t y);
/** 1: left, 2: middle, 3: right. `count` says which click of a row it is. */
void view_button(struct view *v, unsigned button, bool down, unsigned count);
/** One notch of the wheel: down or to the right when `forward`. */
void view_notch(struct view *v, bool across, bool forward);
/** Every button and every key that holds goes up, also one that another program pressed. */
void view_release(struct view *v);
/** How long ago the last input of anybody was. -1: the system does not say. */
int64_t view_idle(struct view *v);

/** A key by its name such as `enter`, `f5` or `a`. */
struct press {
  uint32_t key;
  bool shift;
};
bool view_key(struct view *v, const char *name, struct press *out);
void view_press(struct view *v, uint32_t key, bool down);
/** One character of a text, whatever keys there are. It can let time pass. */
enum outcome view_character(struct desk *d, uint32_t point);

/** Shows the sign, or gives it another text. False: it is not on the screen. */
bool sign_show(struct view *v, const struct screen *at, const char *agent, bool portuguese);
/** What the agent does, in words. Null: nothing. */
void sign_say(struct view *v, const char *action);
void sign_hide(struct view *v);
/** The Stop is there. Koda never presses it. */
bool sign_has(const struct view *v, int32_t x, int32_t y);

#endif
