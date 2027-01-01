/* SHA-256 (FIPS 180-4), HMAC (RFC 2104) and base64url without padding (RFC 4648). */
#ifndef KODA_SHA256_H
#define KODA_SHA256_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum { SHA256_SIZE = 32, SHA256_TEXT = 43 };

struct sha256 {
  uint32_t state[8];
  uint64_t length;
  unsigned char block[64];
  size_t used;
};

void sha256_start(struct sha256 *s);
void sha256_add(struct sha256 *s, const void *data, size_t len);
void sha256_end(struct sha256 *s, unsigned char out[SHA256_SIZE]);

struct hmac {
  struct sha256 inner;
  struct sha256 outer;
};

/** The key has at most 64 bytes. */
void hmac_start(struct hmac *h, const unsigned char *key, size_t len);
void hmac_add(struct hmac *h, const void *data, size_t len);
void hmac_end(struct hmac *h, unsigned char out[SHA256_SIZE]);

/** 32 bytes as 43 characters and a final zero. */
void base64url_32(const unsigned char in[SHA256_SIZE], char out[SHA256_TEXT + 1]);
/** False unless `text` is exactly 43 characters of the alphabet. */
bool base64url_read_32(const char *text, size_t len, unsigned char out[SHA256_SIZE]);

#endif
