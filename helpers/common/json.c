#include "json.h"

#include <stdlib.h>
#include <string.h>

#include "cursor.h"

bool json_is_string(struct span v) { return v.len > 0 && v.at[0] == '"'; }

bool json_is(struct span v, const char *text) {
  struct cursor c = over(v);
  uint32_t point;
  if (!take(&c, '"')) return false;
  for (; c.at < c.end && *c.at != '"'; text++)
    if (*text == '\0' || !character(&c, &point) || point != (unsigned char)*text) return false;
  return *text == '\0';
}

size_t json_length(struct span string_value) {
  struct cursor c = over(string_value);
  size_t units = 0;
  uint32_t point;
  if (!take(&c, '"')) return 0;
  while (c.at < c.end && *c.at != '"' && character(&c, &point)) units += point > 0xffff ? 2 : 1;
  return units;
}

static bool integer(struct span v, double *out) {
  char text[64];
  if (v.len == 0 || v.len >= sizeof text || (v.at[0] != '-' && (v.at[0] < '0' || v.at[0] > '9')))
    return false;
  memcpy(text, v.at, v.len);
  text[v.len] = '\0';
  *out = strtod(text, NULL);
  if (!(*out >= -9007199254740991.0 && *out <= 9007199254740991.0)) return false;
  return (double)(int64_t)*out == *out;
}

bool json_is_integer(struct span v) {
  double ignored;
  return integer(v, &ignored);
}

bool json_same(struct span a, struct span b) {
  double x;
  double y;
  if (integer(a, &x) && integer(b, &y)) return x == y;
  if (!json_is_string(a) || !json_is_string(b)) return false;
  struct cursor p = over(a);
  struct cursor q = over(b);
  (void)take(&p, '"');
  (void)take(&q, '"');
  while (*p.at != '"' && *q.at != '"') {
    uint32_t one;
    uint32_t two;
    if (!character(&p, &one) || !character(&q, &two) || one != two) return false;
  }
  return *p.at == *q.at;
}

enum json_found json_member(struct span object, const char *name, struct span *found) {
  struct cursor c = over(object);
  enum json_found answer = JSON_ABSENT;
  space(&c);
  if (!take(&c, '{')) return JSON_WRONG;
  space(&c);
  if (take(&c, '}')) return JSON_ABSENT;
  do {
    space(&c);
    const unsigned char *key = c.at;
    if (!string(&c)) return JSON_WRONG;
    bool wanted = json_is((struct span){(const char *)key, (size_t)(c.at - key)}, name);
    space(&c);
    if (!take(&c, ':')) return JSON_WRONG;
    space(&c);
    const unsigned char *from = c.at;
    if (!value(&c)) return JSON_WRONG;
    if (wanted) {
      if (answer == JSON_FOUND) return JSON_WRONG;
      *found = (struct span){(const char *)from, (size_t)(c.at - from)};
      answer = JSON_FOUND;
    }
    space(&c);
  } while (take(&c, ','));
  return answer;
}

bool json_compact(struct span v, struct bytes *out, size_t limit) {
  struct cursor c = over(v);
  while (c.at < c.end) {
    space(&c);
    const unsigned char *from = c.at;
    if (c.at == c.end) break;
    if (*c.at == '"') {
      if (!string(&c)) return false;
    } else {
      c.at++;
    }
    if (!bytes_add(out, from, (size_t)(c.at - from), limit)) return false;
  }
  return true;
}

bool json_integer(struct span v, int64_t *out) {
  double number;
  if (!integer(v, &number)) return false;
  *out = (int64_t)number;
  return true;
}

static bool utf8_add(struct bytes *out, uint32_t point, size_t limit) {
  unsigned char text[4];
  size_t len = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  static const unsigned char first[4] = {0, 0xc0, 0xe0, 0xf0};
  for (size_t i = len - 1; i > 0; i--, point >>= 6) text[i] = (unsigned char)(0x80 | (point & 0x3f));
  text[0] = (unsigned char)(first[len - 1] | point);
  return bytes_add(out, text, len, limit);
}

bool json_text(struct span string_value, struct bytes *out, size_t limit) {
  struct cursor c = over(string_value);
  uint32_t point;
  if (!take(&c, '"')) return false;
  while (*c.at != '"')
    if (!character(&c, &point) || point == 0 || (point >= 0xd800 && point <= 0xdfff) ||
        !utf8_add(out, point, limit))
      return false;
  return bytes_add(out, "", 1, limit);
}

enum json_found json_item(struct span array, size_t *from, struct span *item) {
  struct cursor c = over(array);
  if (!take(&c, '[')) return JSON_WRONG;
  if (*from > 0) c.at = (const unsigned char *)array.at + *from;
  space(&c);
  if (*from > 0 && !take(&c, ',')) return JSON_ABSENT;
  space(&c);
  if (*c.at == ']') return JSON_ABSENT;
  const unsigned char *start = c.at;
  if (!value(&c)) return JSON_WRONG;
  *item = (struct span){(const char *)start, (size_t)(c.at - start)};
  *from = (size_t)((const char *)c.at - array.at);
  return JSON_FOUND;
}
