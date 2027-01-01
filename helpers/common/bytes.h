/* A growing buffer with a limit, and the little that every helper needs. */
#ifndef KODA_BYTES_H
#define KODA_BYTES_H

#include <stdbool.h>
#include <stddef.h>

struct bytes {
  unsigned char *data;
  size_t len;
  size_t cap;
};

/** Adds `len` bytes. False when the buffer would pass `limit` or memory is short. */
bool bytes_add(struct bytes *to, const void *from, size_t len, size_t limit);
bool bytes_text(struct bytes *to, const char *text, size_t limit);
/** Drops the first `len` bytes. */
void bytes_drop(struct bytes *from, size_t len);
/** Overwrites what it held. It may have been a secret. */
void bytes_free(struct bytes *b);
/** The compiler may not remove this. */
void wipe(void *at, size_t len);
/** Compares without telling where the first difference is. */
bool same_bytes(const void *a, const void *b, size_t len);

#endif
