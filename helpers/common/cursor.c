#include "cursor.h"

#include <string.h>

enum { DEPTH = 512 };

struct cursor over(struct span text) {
  const unsigned char *at = (const unsigned char *)text.at;
  return (struct cursor){at, at + text.len};
}

void space(struct cursor *c) {
  while (c->at < c->end && (*c->at == ' ' || *c->at == '\t' || *c->at == '\n' || *c->at == '\r'))
    c->at++;
}

bool take(struct cursor *c, char wanted) {
  if (c->at == c->end || *c->at != (unsigned char)wanted) return false;
  c->at++;
  return true;
}

static bool hex4(struct cursor *c, uint32_t *unit) {
  *unit = 0;
  if (c->end - c->at < 4) return false;
  for (int i = 0; i < 4; i++) {
    unsigned char h = *c->at++;
    uint32_t digit;
    if (h >= '0' && h <= '9') digit = h - '0';
    else if ((h | 32) >= 'a' && (h | 32) <= 'f') digit = (uint32_t)(h | 32) - 'a' + 10;
    else return false;
    *unit = *unit << 4 | digit;
  }
  return true;
}

/* One character of UTF-8, without the overlong forms, the surrogates and what passes U+10FFFF. */
static bool utf8(struct cursor *c, uint32_t *point) {
  unsigned char first = *c->at++;
  int more = first < 0x80 ? 0 : first < 0xc2 ? -1 : first < 0xe0 ? 1 : first < 0xf0 ? 2 : first < 0xf5 ? 3 : -1;
  static const uint32_t least[4] = {0, 0x80, 0x800, 0x10000};
  if (more < 0 || c->end - c->at < more) return false;
  *point = more == 0 ? first : first & (0x3fU >> more);
  for (int i = 0; i < more; i++) {
    unsigned char next = *c->at++;
    if ((next & 0xc0) != 0x80) return false;
    *point = *point << 6 | (next & 0x3f);
  }
  return *point >= least[more] && *point <= 0x10ffff && (*point < 0xd800 || *point > 0xdfff);
}

bool character(struct cursor *c, uint32_t *point) {
  static const char names[] = "\"\\/bfnrt";
  static const char means[] = "\"\\/\b\f\n\r\t";
  if (*c->at < 0x20) return false;
  if (*c->at != '\\') return utf8(c, point);
  c->at++;
  if (c->at == c->end) return false;
  unsigned char kind = *c->at++;
  if (kind != 'u') {
    const char *found = kind == 0 ? NULL : strchr(names, kind);
    if (found == NULL) return false;
    *point = (unsigned char)means[found - names];
    return true;
  }
  if (!hex4(c, point)) return false;
  if (*point >= 0xd800 && *point <= 0xdbff && c->end - c->at >= 6 && c->at[0] == '\\' && c->at[1] == 'u') {
    struct cursor ahead = {c->at + 2, c->end};
    uint32_t low;
    if (hex4(&ahead, &low) && low >= 0xdc00 && low <= 0xdfff) {
      *point = 0x10000 + ((*point - 0xd800) << 10) + (low - 0xdc00);
      *c = ahead;
    }
  }
  return true;
}

bool string(struct cursor *c) {
  uint32_t point;
  if (!take(c, '"')) return false;
  while (c->at < c->end && *c->at != '"')
    if (!character(c, &point)) return false;
  return take(c, '"');
}

static bool digits(struct cursor *c) {
  const unsigned char *from = c->at;
  while (c->at < c->end && *c->at >= '0' && *c->at <= '9') c->at++;
  return c->at > from;
}

static bool number(struct cursor *c) {
  (void)take(c, '-');
  if (!take(c, '0') && !digits(c)) return false;
  if (take(c, '.') && !digits(c)) return false;
  if (take(c, 'e') || take(c, 'E')) {
    if (!take(c, '+')) (void)take(c, '-');
    return digits(c);
  }
  return true;
}

static bool word(struct cursor *c, const char *text) {
  size_t len = strlen(text);
  if ((size_t)(c->end - c->at) < len || memcmp(c->at, text, len) != 0) return false;
  c->at += len;
  return true;
}

static bool nested(struct cursor *c, int depth);

static bool items(struct cursor *c, int depth, char close) {
  space(c);
  if (take(c, close)) return true;
  do {
    space(c);
    if (close == '}') {
      if (!string(c)) return false;
      space(c);
      if (!take(c, ':')) return false;
      space(c);
    }
    if (!nested(c, depth)) return false;
    space(c);
  } while (take(c, ','));
  return take(c, close);
}

static bool nested(struct cursor *c, int depth) {
  if (c->at == c->end) return false;
  switch (*c->at) {
    case '"': return string(c);
    case 't': return word(c, "true");
    case 'f': return word(c, "false");
    case 'n': return word(c, "null");
    case '{':
    case '[': {
      char close = *c->at == '{' ? '}' : ']';
      c->at++;
      return depth < DEPTH && items(c, depth + 1, close);
    }
    default: return number(c);
  }
}

bool value(struct cursor *c) { return nested(c, 0); }

bool json_valid(struct span text) {
  struct cursor c = over(text);
  space(&c);
  if (!value(&c)) return false;
  space(&c);
  return c.at == c.end;
}
