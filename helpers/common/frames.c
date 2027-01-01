#include "frames.h"

#include <string.h>

static int sextet(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  return c == '+' ? 62 : c == '/' ? 63 : -1;
}

/* Padded base64. The bits that the padding leaves over have to be zero. */
static bool decode(const unsigned char *text, size_t len, unsigned char *out, size_t *size) {
  size_t pad = text[len - 1] != '=' ? 0 : text[len - 2] != '=' ? 1 : 2;
  *size = 0;
  for (size_t i = 0; i < len; i += 4) {
    size_t have = i + 4 == len ? 4 - pad : 4;
    unsigned long bits = 0;
    for (size_t k = 0; k < 4; k++) {
      int one = k < have ? sextet(text[i + k]) : 0;
      if (one < 0) return false;
      bits = bits << 6 | (unsigned long)one;
    }
    for (size_t k = 0; k + 1 < have; k++)
      out[(*size)++] = (unsigned char)(bits >> (16 - 8 * k) & 0xff);
    if (have < 4 && (bits & (have == 3 ? 0xffUL : 0xffffUL)) != 0) return false;
  }
  return true;
}

/* The number of bytes of the line that starts like this, or 0. */
static size_t length(const unsigned char *head) {
  size_t count = 0;
  for (size_t i = 1; i <= 4; i++) {
    if (head[i] < '0' || head[i] > '9') return 0;
    count = count * 10 + (size_t)(head[i] - '0');
  }
  if (head[0] != 'D') return head[5] == '\n' && count == 0 ? 6 : 0;
  return head[5] == ':' && count > 0 && count <= FRAME_TEXT && count % 4 == 0 ? count + 7 : 0;
}

static enum frame whole(struct frames *f, size_t len, unsigned char *data, size_t *size) {
  switch (f->line[0]) {
    case 'D':
      if (f->closed || f->line[len - 1] != '\n' || !decode(f->line + 6, len - 7, data, size))
        return FRAME_BAD;
      return FRAME_DATA;
    case 'H': return FRAME_HEART;
    case 'C':
      if (f->closed) return FRAME_BAD;
      f->closed = true;
      return FRAME_CLOSE;
    case 'T': return FRAME_TERM;
    case 'K': return FRAME_KILL;
    default: return FRAME_BAD;
  }
}

enum frame frames_next(struct frames *f, const unsigned char **at, size_t *len,
                       unsigned char *data, size_t *size) {
  while (*len > 0) {
    size_t wanted = f->have < 6 ? 6 : length(f->line);
    size_t now = wanted - f->have < *len ? wanted - f->have : *len;
    memcpy(f->line + f->have, *at, now);
    f->have += now;
    *at += now;
    *len -= now;
    if (f->have < 6) break;
    wanted = length(f->line);
    if (wanted == 0) return FRAME_BAD;
    if (f->have == wanted) {
      f->have = 0;
      return whole(f, wanted, data, size);
    }
  }
  return FRAME_MORE;
}
