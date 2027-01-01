#include "bytes.h"

#include <stdlib.h>
#include <string.h>

void wipe(void *at, size_t len) {
  volatile unsigned char *p = at;
  while (len-- > 0) *p++ = 0;
}

bool same_bytes(const void *a, const void *b, size_t len) {
  const unsigned char *x = a;
  const unsigned char *y = b;
  unsigned char diff = 0;
  for (size_t i = 0; i < len; i++) diff |= (unsigned char)(x[i] ^ y[i]);
  return diff == 0;
}

bool bytes_add(struct bytes *to, const void *from, size_t len, size_t limit) {
  if (to->len > limit || len > limit - to->len) return false;
  if (to->len + len > to->cap) {
    size_t cap = to->cap > 0 ? to->cap : 256;
    while (cap < to->len + len) cap *= 2;
    /* Not realloc: the old copy may hold a secret. */
    unsigned char *next = malloc(cap);
    if (next == NULL) return false;
    if (to->len > 0) memcpy(next, to->data, to->len);
    if (to->data != NULL) wipe(to->data, to->cap);
    free(to->data);
    to->data = next;
    to->cap = cap;
  }
  if (len > 0) memcpy(to->data + to->len, from, len);
  to->len += len;
  return true;
}

bool bytes_text(struct bytes *to, const char *text, size_t limit) {
  return bytes_add(to, text, strlen(text), limit);
}

void bytes_drop(struct bytes *from, size_t len) {
  if (len > from->len) len = from->len;
  from->len -= len;
  if (from->len > 0) memmove(from->data, from->data + len, from->len);
}

void bytes_free(struct bytes *b) {
  if (b->data != NULL) wipe(b->data, b->cap);
  free(b->data);
  b->data = NULL;
  b->len = 0;
  b->cap = 0;
}
