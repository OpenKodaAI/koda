/*
 * The sign that says who works on this computer, with its Stop (L23 §5.11). It lies over every
 * window. Only its Stop takes a click, so the rest of it hides a strip of the screen and no more.
 */
#ifndef KODA_DESK_SIGN_H
#define KODA_DESK_SIGN_H

#include "screen.h"

enum { SIGN_TEXT = 96 };

struct sign {
  uint32_t window;
  uint32_t stop;
  uint32_t pen;
  uint32_t font;
  /** The Stop on the display, or the whole sign when the server cannot let clicks through. */
  struct screen target;
  /** Who works here, and what it does right now, with room for the longest one. */
  char text[SIGN_TEXT];
  size_t who;
  const char *stop_text;
  uint16_t letter;
  int16_t ascent;
  int64_t raised_at;
};

bool sign_open(struct x11 *x, struct sign *s, const struct screen *at, const char *agent,
               bool portuguese);
void sign_tell(struct x11 *x, struct sign *s, const char *action);
void sign_close(struct x11 *x, struct sign *s);
/** Paints it again and brings it to the front, when the server said that it needs this. */
void sign_care(struct x11 *x, struct sign *s);
bool sign_covers(const struct sign *s, int32_t x, int32_t y);

#endif
