#include "qoi.h"

#include <stdlib.h>
#include <string.h>

enum { HEAD = 14, TAIL = 8, INDEX = 0x00, DIFF = 0x40, LUMA = 0x80, RUN = 0xc0, RGB = 0xfe };
enum { RUN_MAX = 62 };

struct color {
  unsigned char r, g, b;
  /* 255 for every pixel. A place of the index that nobody used has 0. */
  unsigned char a;
};

static bool same(struct color a, struct color b) { return memcmp(&a, &b, sizeof a) == 0; }

static unsigned char *big32(unsigned char *at, uint32_t value) {
  for (int shift = 24; shift >= 0; shift -= 8) *at++ = (unsigned char)(value >> shift);
  return at;
}

/* The shortest form of a pixel that is not the one before it. */
static unsigned char *one(unsigned char *at, struct color now, struct color last,
                          struct color seen[64]) {
  size_t slot = (now.r * 3u + now.g * 5u + now.b * 7u + 255u * 11u) % 64;
  if (same(seen[slot], now)) {
    *at++ = (unsigned char)(INDEX | slot);
    return at;
  }
  seen[slot] = now;
  int r = (signed char)(now.r - last.r);
  int g = (signed char)(now.g - last.g);
  int b = (signed char)(now.b - last.b);
  if (r >= -2 && r <= 1 && g >= -2 && g <= 1 && b >= -2 && b <= 1) {
    *at++ = (unsigned char)(DIFF | (r + 2) << 4 | (g + 2) << 2 | (b + 2));
  } else if (g >= -32 && g <= 31 && r - g >= -8 && r - g <= 7 && b - g >= -8 && b - g <= 7) {
    *at++ = (unsigned char)(LUMA | (g + 32));
    *at++ = (unsigned char)((r - g + 8) << 4 | (b - g + 8));
  } else {
    *at++ = RGB;
    *at++ = now.r;
    *at++ = now.g;
    *at++ = now.b;
  }
  return at;
}

bool qoi_write(const unsigned char *pixels, uint32_t width, uint32_t height, struct bytes *file) {
  struct color seen[64];
  struct color last = {0, 0, 0, 255};
  size_t count = (size_t)width * height;
  unsigned char *start = malloc(HEAD + count * 4 + TAIL);
  if (start == NULL) return false;
  unsigned char *at = start;
  memset(seen, 0, sizeof seen);
  memcpy(at, "qoif", 4);
  at = big32(at + 4, width);
  at = big32(at, height);
  *at++ = 3;
  *at++ = 0;
  unsigned run = 0;
  for (size_t i = 0; i < count; i++, pixels += 4) {
    struct color now = {pixels[2], pixels[1], pixels[0], 255};
    bool again = same(now, last);
    if (again) run++;
    if (run > 0 && (!again || run == RUN_MAX || i + 1 == count)) {
      *at++ = (unsigned char)(RUN | (run - 1));
      run = 0;
    }
    if (again) continue;
    at = one(at, now, last, seen);
    last = now;
  }
  memset(at, 0, TAIL - 1);
  at[TAIL - 1] = 1;
  file->data = start;
  file->len = (size_t)(at - start) + TAIL;
  file->cap = file->len;
  return true;
}
