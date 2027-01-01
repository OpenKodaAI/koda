#include "view.h"

#include <errno.h>
#include <poll.h>
#include <string.h>

#include "../desk.h"
#include "../names.h"

/* The session of a person at an X server, behind the interface of `../view.h`. */

enum { KEY_DOWN = 2, KEY_UP = 3, BUTTON_DOWN = 4, BUTTON_UP = 5, MOTION = 6 };
enum { SETTLE_MS = 100 };
static const uint32_t HELD[] = {0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe9, 0xffea, 0xffeb, 0xffec, 0xfe03};

void view_wait(struct view *v, struct peer *p, int64_t ms, struct news *out) {
  struct pollfd set[2] = {{v->x.s, POLLIN, 0}, {p->in, POLLIN, 0}};
  int n = poll(set, 2, (int)ms);
  out->peer = (n < 0 && errno != EINTR) || (n > 0 && set[1].revents != 0);
  x11_events(&v->x);
  if (v->x.lost) return;
  sign_care(&v->x, &v->sign);
  out->stop = v->x.stop_pressed;
  out->displays = v->x.displays_changed;
  v->x.stop_pressed = v->x.displays_changed = false;
}
const char *view_none(void) { return "no-display"; }
bool view_lost(const struct view *v) { return v->x.lost; }
bool view_moves(const struct view *v) { return v->x.xtest != 0; }

size_t view_screens(struct view *v, struct screen out[SCREENS_MAX]) {
  return screens_now(&v->x, out);
}
void view_watch(struct view *v) { screens_watch(&v->x); }
enum outcome view_picture(struct view *v, const struct screen *of, struct bytes *file) {
  if (!v->x.plain_pixels) return UNSUPPORTED;
  return screen_picture(&v->x, of, file) ? DONE : FAILED;
}
/* An X server asks nobody. */
const char *view_permission(struct view *v, bool screen) {
  (void)v;
  (void)screen;
  return "unsupported";
}
void view_ask(struct view *v, bool screen) {
  (void)v;
  (void)screen;
}

static void fake(struct view *v, uint8_t kind, uint8_t detail, int32_t x, int32_t y) {
  struct request r;
  request_start(&r, v->x.xtest, 2);
  put8(&r, kind);
  put8(&r, detail);
  put16(&r, 0);
  put32(&r, 0);
  put32(&r, kind == MOTION ? v->x.root : 0);
  put32(&r, 0);
  put32(&r, 0);
  put16(&r, (uint32_t)x);
  put16(&r, (uint32_t)y);
  put32(&r, 0);
  put32(&r, 0);
  (void)x11_send(&v->x, &r);
  (void)x11_sync(&v->x);
}

bool view_pointer(struct view *v, int32_t *x, int32_t *y) {
  struct request r;
  struct bytes answer = {0};
  request_start(&r, 38, 0); /* QueryPointer */
  put32(&r, v->x.root);
  bool good = x11_ask(&v->x, &r, &answer);
  if (good) {
    *x = (int16_t)get16(answer.data + 16);
    *y = (int16_t)get16(answer.data + 18);
  }
  bytes_free(&answer);
  return good;
}

int64_t view_idle(struct view *v) {
  struct request r;
  struct bytes answer = {0};
  int64_t idle = -1;
  if (v->x.saver == 0) return idle;
  request_start(&r, v->x.saver, 1); /* ScreenSaverQueryInfo */
  put32(&r, v->x.root);
  if (x11_ask(&v->x, &r, &answer)) idle = get32(answer.data + 16);
  bytes_free(&answer);
  return idle;
}

/* A client of an X server has no more rights than another one. */
enum outcome view_target(struct view *v, bool at_keys, int32_t x, int32_t y) {
  (void)v;
  (void)at_keys;
  (void)x;
  (void)y;
  return DONE;
}
void view_move(struct view *v, int32_t x, int32_t y) { fake(v, MOTION, 0, x, y); }
void view_button(struct view *v, unsigned button, bool down, unsigned count) {
  (void)count;
  fake(v, down ? BUTTON_DOWN : BUTTON_UP, (uint8_t)button, 0, 0);
}
/* The wheel is four more buttons. */
void view_notch(struct view *v, bool across, bool forward) {
  uint8_t button = (uint8_t)((across ? 6 : 4) + (forward ? 1 : 0));
  fake(v, BUTTON_DOWN, button, 0, 0);
  fake(v, BUTTON_UP, button, 0, 0);
}

void view_release(struct view *v) {
  for (uint8_t button = 1; button <= 3; button++) fake(v, BUTTON_UP, button, 0, 0);
  if (!keys_read(&v->x, &v->keys)) return;
  for (size_t i = 0; i < sizeof HELD / sizeof *HELD; i++)
    for (size_t key = 0; key < KEYS; key++)
      if (v->keys.plain[key] == HELD[i]) fake(v, KEY_UP, (uint8_t)key, 0, 0);
}

bool view_key(struct view *v, const char *name, struct press *out) {
  uint32_t symbol = key_named(name);
  return symbol != 0 && keys_read(&v->x, &v->keys) && keys_find(&v->keys, symbol, out);
}
void view_press(struct view *v, uint32_t key, bool down) {
  fake(v, down ? KEY_DOWN : KEY_UP, (uint8_t)key, 0, 0);
}

enum outcome view_character(struct desk *d, uint32_t point) {
  struct view *v = d->view;
  struct press key;
  struct press shift;
  bool fresh = false;
  bool named = point == '\n' || point == '\t';
  bool known = named ? keys_read(&v->x, &v->keys) &&
                           keys_find(&v->keys, point == '\n' ? KEY_ENTER : KEY_TAB, &key)
                     : keys_character(&v->x, &v->keys, point, &key, &fresh);
  if (!known) return v->x.lost ? FAILED : UNSUPPORTED;
  /* A program sees a new key some time after it was changed. */
  if (fresh && (!x11_sync(&v->x) || !desk_wait(d, SETTLE_MS))) return FAILED;
  bool with = key.shift && keys_find(&v->keys, KEY_SHIFT, &shift);
  if (with) view_press(v, shift.key, true);
  view_press(v, key.key, true);
  view_press(v, key.key, false);
  if (with) view_press(v, shift.key, false);
  return v->x.lost ? FAILED : DONE;
}

bool sign_show(struct view *v, const struct screen *at, const char *agent, bool portuguese) {
  return sign_open(&v->x, &v->sign, at, agent, portuguese);
}
void sign_say(struct view *v, const char *action) { sign_tell(&v->x, &v->sign, action); }
void sign_hide(struct view *v) { sign_close(&v->x, &v->sign); }
bool sign_has(const struct view *v, int32_t x, int32_t y) { return sign_covers(&v->sign, x, y); }
