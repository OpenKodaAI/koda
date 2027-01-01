#include "screen.h"

#include <string.h>

#include "../qoi.h"

enum { GET_IMAGE = 73, GET_ATOM_NAME = 17, PIXMAP = 2 };
enum { RANDR_VERSION = 0, RANDR_SELECT = 4, RANDR_MONITORS = 42 };

static void name_of(struct x11 *x, uint32_t atom, char out[SCREEN_NAME]) {
  struct request r;
  struct bytes answer = {0};
  request_start(&r, GET_ATOM_NAME, 0);
  put32(&r, atom);
  size_t len = 0;
  if (x11_ask(x, &r, &answer)) {
    len = get16(answer.data + 8);
    if (len > SCREEN_NAME - 1) len = SCREEN_NAME - 1;
    if (len > answer.len - EVENT_SIZE) len = 0;
    for (size_t i = 0; i < len; i++) {
      unsigned char c = answer.data[EVENT_SIZE + i];
      /* It goes into JSON as it is. */
      bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
      out[i] = plain || c == '-' || c == '.' ? (char)c : '_';
    }
  }
  out[len] = '\0';
  bytes_free(&answer);
}

static size_t monitors(struct x11 *x, struct screen out[SCREENS_MAX]) {
  struct request r;
  struct bytes answer = {0};
  size_t count = 0;
  if (x->randr == 0) return 0;
  request_start(&r, x->randr, RANDR_VERSION);
  put32(&r, 1);
  put32(&r, 5);
  bool good = x11_ask(x, &r, &answer) &&
              (get32(answer.data + 8) > 1 || get32(answer.data + 12) >= 5);
  request_start(&r, x->randr, RANDR_MONITORS);
  put32(&r, x->root);
  put8(&r, 1);
  if (good && x11_ask(x, &r, &answer)) {
    uint32_t atoms[SCREENS_MAX];
    size_t at = EVENT_SIZE;
    for (uint32_t left = get32(answer.data + 12); left > 0 && count < SCREENS_MAX; left--) {
      const unsigned char *m = answer.data + at;
      if (answer.len - at < 24) break;
      struct screen *s = &out[count];
      s->x = (int16_t)get16(m + 8);
      s->y = (int16_t)get16(m + 10);
      s->width = get16(m + 12);
      s->height = get16(m + 14);
      s->scale_percent = 100;
      s->primary = m[4] != 0;
      atoms[count] = get32(m);
      if (s->width > 0 && s->height > 0) count++;
      at += 24 + (size_t)get16(m + 6) * 4;
      if (at > answer.len) break;
    }
    for (size_t i = 0; i < count; i++) name_of(x, atoms[i], out[i].name);
  }
  bytes_free(&answer);
  return x->lost ? 0 : count;
}

size_t screens_now(struct x11 *x, struct screen out[SCREENS_MAX]) {
  size_t count = monitors(x, out);
  bool primary = false;
  for (size_t i = 0; i < count; i++) primary = primary || out[i].primary;
  if (count > 0 && !primary) out[0].primary = true;
  if (count > 0 || x->lost) return count;
  out[0] = (struct screen){0, 0, x->width, x->height, 100, true, "screen"};
  return 1;
}

void screens_watch(struct x11 *x) {
  struct request r;
  if (x->randr == 0) return;
  request_start(&r, x->randr, RANDR_SELECT);
  put32(&r, x->root);
  put16(&r, 1);
  put16(&r, 0);
  (void)x11_send(x, &r);
}

bool screen_picture(struct x11 *x, const struct screen *of, struct bytes *file) {
  struct request r;
  struct bytes answer = {0};
  if (!x->plain_pixels) return false;
  request_start(&r, GET_IMAGE, PIXMAP);
  put32(&r, x->root);
  put16(&r, (uint32_t)of->x);
  put16(&r, (uint32_t)of->y);
  put16(&r, of->width);
  put16(&r, of->height);
  put32(&r, 0xffffffff);
  bool good = x11_ask(x, &r, &answer) &&
              answer.len - EVENT_SIZE >= (uint64_t)of->width * of->height * 4 &&
              qoi_write(answer.data + EVENT_SIZE, of->width, of->height, file);
  bytes_free(&answer);
  return good;
}
