#include "sha256.h"

#include <string.h>

#include "bytes.h"

static const uint32_t K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2};

static uint32_t rotate(uint32_t x, unsigned n) { return (x >> n) | (x << (32 - n)); }

static void block(struct sha256 *s, const unsigned char *p) {
  uint32_t w[64];
  uint32_t v[8];
  for (size_t i = 0; i < 16; i++)
    w[i] = (uint32_t)p[4 * i] << 24 | (uint32_t)p[4 * i + 1] << 16 | (uint32_t)p[4 * i + 2] << 8 |
           (uint32_t)p[4 * i + 3];
  for (size_t i = 16; i < 64; i++) {
    uint32_t a = rotate(w[i - 15], 7) ^ rotate(w[i - 15], 18) ^ (w[i - 15] >> 3);
    uint32_t b = rotate(w[i - 2], 17) ^ rotate(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + a + w[i - 7] + b;
  }
  memcpy(v, s->state, sizeof v);
  for (size_t i = 0; i < 64; i++) {
    uint32_t e = rotate(v[4], 6) ^ rotate(v[4], 11) ^ rotate(v[4], 25);
    uint32_t t1 = v[7] + e + ((v[4] & v[5]) ^ (~v[4] & v[6])) + K[i] + w[i];
    uint32_t a = rotate(v[0], 2) ^ rotate(v[0], 13) ^ rotate(v[0], 22);
    uint32_t t2 = a + ((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]));
    memmove(v + 1, v, 7 * sizeof v[0]);
    v[4] += t1;
    v[0] = t1 + t2;
  }
  for (size_t i = 0; i < 8; i++) s->state[i] += v[i];
  wipe(w, sizeof w);
  wipe(v, sizeof v);
}

void sha256_start(struct sha256 *s) {
  static const uint32_t start[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  memset(s, 0, sizeof *s);
  memcpy(s->state, start, sizeof start);
}

void sha256_add(struct sha256 *s, const void *data, size_t len) {
  const unsigned char *p = data;
  s->length += len;
  while (len > 0) {
    if (s->used == 0 && len >= 64) {
      block(s, p);
      p += 64;
      len -= 64;
      continue;
    }
    size_t part = 64 - s->used < len ? 64 - s->used : len;
    memcpy(s->block + s->used, p, part);
    s->used += part;
    p += part;
    len -= part;
    if (s->used == 64) {
      block(s, s->block);
      s->used = 0;
    }
  }
}

void sha256_end(struct sha256 *s, unsigned char out[SHA256_SIZE]) {
  uint64_t bits = s->length * 8;
  unsigned char tail[72] = {0x80};
  size_t zeros = (s->used < 56 ? 56 : 120) - s->used;
  for (size_t i = 0; i < 8; i++) tail[zeros + i] = (unsigned char)(bits >> (56 - 8 * i));
  sha256_add(s, tail, zeros + 8);
  for (size_t i = 0; i < 32; i++) out[i] = (unsigned char)(s->state[i / 4] >> (24 - 8 * (i % 4)));
  wipe(s, sizeof *s);
}

void hmac_start(struct hmac *h, const unsigned char *key, size_t len) {
  unsigned char pad[64];
  sha256_start(&h->inner);
  sha256_start(&h->outer);
  if (len > sizeof pad) len = sizeof pad;
  for (size_t i = 0; i < sizeof pad; i++) pad[i] = (unsigned char)((i < len ? key[i] : 0) ^ 0x36);
  sha256_add(&h->inner, pad, sizeof pad);
  for (size_t i = 0; i < sizeof pad; i++) pad[i] ^= 0x36 ^ 0x5c;
  sha256_add(&h->outer, pad, sizeof pad);
  wipe(pad, sizeof pad);
}

void hmac_add(struct hmac *h, const void *data, size_t len) { sha256_add(&h->inner, data, len); }

void hmac_end(struct hmac *h, unsigned char out[SHA256_SIZE]) {
  sha256_end(&h->inner, out);
  sha256_add(&h->outer, out, SHA256_SIZE);
  sha256_end(&h->outer, out);
}

static const char ALPHABET[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

void base64url_32(const unsigned char in[SHA256_SIZE], char out[SHA256_TEXT + 1]) {
  uint32_t bits = 0;
  unsigned count = 0;
  size_t at = 0;
  for (size_t i = 0; i < SHA256_SIZE; i++) {
    bits = bits << 8 | in[i];
    for (count += 8; count >= 6; count -= 6) out[at++] = ALPHABET[bits >> (count - 6) & 63];
  }
  out[at++] = ALPHABET[bits << (6 - count) & 63];
  out[at] = '\0';
}

bool base64url_read_32(const char *text, size_t len, unsigned char out[SHA256_SIZE]) {
  uint32_t bits = 0;
  unsigned count = 0;
  size_t at = 0;
  if (len != SHA256_TEXT) return false;
  for (size_t i = 0; i < len; i++) {
    const char *found = text[i] == '\0' ? NULL : strchr(ALPHABET, text[i]);
    if (found == NULL) return false;
    bits = bits << 6 | (uint32_t)(found - ALPHABET);
    count += 6;
    if (count >= 8 && at < SHA256_SIZE) {
      count -= 8;
      out[at++] = (unsigned char)(bits >> count);
    }
  }
  return at == SHA256_SIZE;
}
