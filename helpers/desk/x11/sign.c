#include "sign.h"

#include <stdio.h>
#include <string.h>

#include "../words.h"

enum { DARK = 0x1f1f1f, LIGHT = 0xffffff, RED = 0xc62828 };
enum { GAP = 10, RAISE_MS = 1000 };
enum { PRESS_EVENT = 0x4, EXPOSE_EVENT = 0x8000, VISIBLE_EVENT = 0x10000 };

/* The fonts that every server has built in know Latin-1. Another letter becomes a question mark. */
static size_t latin(const char *text, char *out, size_t room) {
  size_t len = 0;
  for (const unsigned char *at = (const unsigned char *)text; *at != 0 && len + 1 < room;) {
    uint32_t point = next_point(&at);
    bool known = (point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff);
    out[len++] = known ? (char)(unsigned char)point : '?';
  }
  out[len] = '\0';
  return len;
}

static uint32_t window(struct x11 *x, uint32_t parent, const struct screen *at, uint32_t color,
                       uint32_t events) {
  struct request r;
  uint32_t id = x11_id(x);
  request_start(&r, 1, 0); /* CreateWindow, with the depth and the visual of its parent */
  put32(&r, id);
  put32(&r, parent);
  put16(&r, (uint32_t)at->x);
  put16(&r, (uint32_t)at->y);
  put16(&r, at->width);
  put16(&r, at->height);
  put16(&r, 0);
  put16(&r, 1);
  put32(&r, 0);
  put32(&r, 0x2 | 0x200 | 0x800);
  put32(&r, x->plain_pixels ? color : x->black);
  put32(&r, 1);
  put32(&r, events);
  (void)x11_send(x, &r);
  return id;
}

/* Requests that name one thing. */
static void about(struct x11 *x, uint8_t opcode, uint32_t id) {
  struct request r;
  request_start(&r, opcode, 0);
  put32(&r, id);
  (void)x11_send(x, &r);
}

static void font(struct x11 *x, struct sign *s) {
  static const char *const NAMES[] = {"10x20", "fixed"};
  struct request r;
  struct bytes answer = {0};
  s->letter = 6;
  s->ascent = 11;
  s->font = 0;
  for (size_t i = 0; i < 2 && s->font == 0; i++) {
    uint32_t id = x11_id(x);
    request_start(&r, 45, 0); /* OpenFont */
    put32(&r, id);
    put16(&r, (uint32_t)strlen(NAMES[i]));
    put16(&r, 0);
    put_text(&r, NAMES[i], strlen(NAMES[i]));
    (void)x11_send(x, &r);
    request_start(&r, 47, 0); /* QueryFont */
    put32(&r, id);
    if (!x11_ask(x, &r, &answer) || answer.len < 60) continue;
    s->font = id;
    s->letter = get16(answer.data + 28);
    s->ascent = (int16_t)get16(answer.data + 52);
  }
  bytes_free(&answer);
}

static void pen(struct x11 *x, struct sign *s, uint32_t behind) {
  struct request r;
  bool fresh = s->pen == 0;
  if (fresh) s->pen = x11_id(x);
  request_start(&r, fresh ? 55 : 56, 0); /* CreateGC, ChangeGC */
  put32(&r, s->pen);
  if (fresh) put32(&r, s->window);
  put32(&r, 0x4 | 0x8 | (s->font != 0 ? 0x4000u : 0));
  put32(&r, x->plain_pixels ? LIGHT : x->white);
  put32(&r, x->plain_pixels ? behind : x->black);
  if (s->font != 0) put32(&r, s->font);
  (void)x11_send(x, &r);
}

static void words(struct x11 *x, const struct sign *s, uint32_t on, const char *text) {
  struct request r;
  size_t len = strlen(text);
  if (s->font == 0) return;
  request_start(&r, 76, (uint8_t)len); /* ImageText8 */
  put32(&r, on);
  put32(&r, s->pen);
  put16(&r, GAP);
  put16(&r, (uint32_t)(s->ascent + GAP / 2));
  put_text(&r, text, len);
  (void)x11_send(x, &r);
}

static void paint(struct x11 *x, struct sign *s) {
  pen(x, s, DARK);
  words(x, s, s->window, s->text);
  pen(x, s, RED);
  words(x, s, s->stop, s->stop_text);
}

static void raise_it(struct x11 *x, struct sign *s) {
  struct request r;
  request_start(&r, 12, 0); /* ConfigureWindow */
  put32(&r, s->window);
  put32(&r, 0x40);
  put32(&r, 0);
  (void)x11_send(x, &r);
  s->raised_at = now_ms();
}

/* Clicks go through everything but this rectangle. */
static void only_stop(struct x11 *x, const struct sign *s, const struct screen *stop) {
  struct request r;
  request_start(&r, x->shape, 1); /* ShapeRectangles */
  put8(&r, 0);
  put8(&r, 2);
  put16(&r, 0);
  put32(&r, s->window);
  put32(&r, 0);
  put16(&r, (uint32_t)stop->x);
  put16(&r, (uint32_t)stop->y);
  put16(&r, stop->width);
  put16(&r, stop->height);
  (void)x11_send(x, &r);
}

static bool on_screen(struct x11 *x, uint32_t id) {
  struct request r;
  struct bytes answer = {0};
  request_start(&r, 3, 0); /* GetWindowAttributes */
  put32(&r, id);
  bool good = x11_ask(x, &r, &answer) && answer.data[26] == 2;
  bytes_free(&answer);
  return good;
}

/* The text keeps its length, so nothing of the one before it stays on the screen. */
static void says(struct sign *s, const char *action) {
  (void)snprintf(s->text + s->who, sizeof s->text - s->who, "%s%-*s", *action != '\0' ? ": " : "  ",
                 ACTION_SHOWN - 2, action);
}

void sign_tell(struct x11 *x, struct sign *s, const char *action) {
  if (s->window == 0) return;
  says(s, action == NULL ? "" : action);
  paint(x, s);
}

bool sign_open(struct x11 *x, struct sign *s, const struct screen *at, const char *agent,
               bool portuguese) {
  char name[AGENT_SHOWN + 1];
  char uses[AGENT_SHOWN + 1];
  sign_close(x, s);
  size_t shown = latin(agent, name, sizeof name);
  (void)latin(words_uses(portuguese), uses, sizeof uses);
  int len = snprintf(s->text, sizeof s->text, "%s %s", shown > 0 ? name : "Koda", uses);
  s->who = (size_t)len;
  says(s, "");
  s->stop_text = words_stop(portuguese);
  font(x, s);
  uint32_t height = (uint32_t)(s->ascent + s->ascent / 4 + GAP);
  struct screen whole = {.height = height, .width = ((uint32_t)len + ACTION_SHOWN) * s->letter + 2 * GAP};
  struct screen stop = {.x = (int32_t)whole.width, .height = height};
  stop.width = (uint32_t)strlen(s->stop_text) * s->letter + 2 * GAP;
  whole.width += stop.width;
  whole.x = at->x + ((int32_t)at->width - (int32_t)whole.width) / 2;
  whole.y = at->y;
  s->window = window(x, x->root, &whole, DARK, EXPOSE_EVENT | VISIBLE_EVENT);
  s->stop = window(x, s->window, &stop, RED, EXPOSE_EVENT | PRESS_EVENT);
  x->sign = s->window;
  x->stop = s->stop;
  if (x->shape != 0) only_stop(x, s, &stop);
  s->target = x->shape != 0 ? stop : whole;
  if (x->shape != 0) {
    s->target.x += whole.x;
    s->target.y += whole.y;
  }
  about(x, 8, s->stop); /* MapWindow */
  about(x, 8, s->window);
  raise_it(x, s);
  paint(x, s);
  if (on_screen(x, s->stop)) return true;
  sign_close(x, s);
  return false;
}

void sign_close(struct x11 *x, struct sign *s) {
  x->sign = 0;
  x->stop = 0;
  if (s->window == 0) return;
  about(x, 4, s->window); /* DestroyWindow */
  if (s->pen != 0) about(x, 60, s->pen);
  if (s->font != 0) about(x, 46, s->font);
  memset(s, 0, sizeof *s);
  (void)x11_sync(x);
}

void sign_care(struct x11 *x, struct sign *s) {
  if (s->window == 0) return;
  if (x->sign_exposed) paint(x, s);
  x->sign_exposed = false;
  /* Another window that wants to be the first one gets no race. */
  if (!x->sign_covered || now_ms() - s->raised_at < RAISE_MS) return;
  x->sign_covered = false;
  raise_it(x, s);
}

bool sign_covers(const struct sign *s, int32_t x, int32_t y) {
  const struct screen *t = &s->target;
  return s->window != 0 && x >= t->x - 1 && y >= t->y - 1 && x <= t->x + (int32_t)t->width &&
         y <= t->y + (int32_t)t->height;
}
