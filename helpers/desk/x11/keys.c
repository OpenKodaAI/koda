#include "keys.h"

#include <stdlib.h>
#include <string.h>

#include "../../common/platform.h"

enum { GET_MAPPING = 101, CHANGE_MAPPING = 100, QUERY_POINTER = 38 };
enum { LOCK_BIT = 0x02, LAYOUT_BITS = 0x6000, UNICODE = 0x01000000 };

uint32_t symbol_of(uint32_t point) {
  bool latin = (point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff);
  return latin ? point : UNICODE + point;
}

/*
 * A program that was killed left the symbol of `lend` behind. No layout names one character above
 * ASCII four times on a key, so that key is free again.
 */
static bool left_behind(const unsigned char *symbols, size_t count) {
  uint32_t one = get32(symbols);
  if (count < 4 || !((one >= 0xa0 && one <= 0xff) || one >= UNICODE)) return false;
  for (size_t i = 1; i < 4; i++)
    if (get32(symbols + i * 4) != one) return false;
  return true;
}

bool keys_read(struct x11 *x, struct keys *k) {
  struct request r;
  struct bytes answer = {0};
  if (k->known && !x->keyboard_changed) return true;
  request_start(&r, GET_MAPPING, 0);
  put8(&r, x->min_key);
  put8(&r, (uint8_t)(x->max_key - x->min_key + 1));
  bool good = x11_ask(x, &r, &answer);
  size_t each = good ? answer.data[1] : 0;
  size_t keys = x->max_key - x->min_key + 1u;
  if (good && each > 0 && answer.len >= EVENT_SIZE + keys * each * 4) {
    uint8_t used[KEYS];
    size_t uses = 0;
    k->spares = 0;
    /* The last keys are the ones that a keyboard uses least. */
    for (size_t i = keys; i-- > 0;) {
      const unsigned char *own = answer.data + EVENT_SIZE + i * each * 4;
      size_t key = x->min_key + i;
      bool none = true;
      for (size_t n = 0; n < each; n++) none = none && get32(own + n * 4) == 0;
      bool left = !none && left_behind(own, each);
      k->plain[key] = none || left ? 0 : get32(own);
      k->shifted[key] = none || left || each < 2 ? 0 : get32(own + 4);
      if (none) k->spare[k->spares++] = (uint8_t)key;
      if (left) used[uses++] = (uint8_t)key;
    }
    memcpy(k->spare + k->spares, used, uses);
    k->spares += uses;
    k->known = true;
    x->keyboard_changed = false;
  }
  bytes_free(&answer);
  return good && k->known;
}

bool keys_find(const struct keys *k, uint32_t symbol, struct press *out) {
  for (int level = 0; level < 2; level++)
    for (size_t key = 0; key < KEYS; key++)
      if (symbol != 0 && (level == 0 ? k->plain : k->shifted)[key] == symbol) {
        *out = (struct press){(uint32_t)key, level == 1};
        return true;
      }
  return false;
}

/* Gives a free key this symbol in both levels of both layouts, whatever layout is chosen. */
static bool lend(struct x11 *x, struct keys *k, uint32_t symbol, uint8_t *key) {
  for (size_t i = 0; i < k->borrowing; i++)
    if (k->borrowed[i].symbol == symbol) {
      *key = k->borrowed[i].key;
      memmove(&k->borrowed[i], &k->borrowed[i + 1], (k->borrowing - i - 1) * sizeof *k->borrowed);
      k->borrowed[k->borrowing - 1].symbol = symbol;
      k->borrowed[k->borrowing - 1].key = *key;
      return false;
    }
  *key = 0;
  for (size_t i = 0; i < k->spares && k->borrowing < BORROWED && *key == 0; i++) {
    bool taken = false;
    for (size_t n = 0; n < k->borrowing; n++) taken = taken || k->borrowed[n].key == k->spare[i];
    if (!taken) *key = k->spare[i];
  }
  if (*key == 0 && k->borrowing > 0) {
    *key = k->borrowed[0].key;
    memmove(&k->borrowed[0], &k->borrowed[1], --k->borrowing * sizeof *k->borrowed);
  }
  if (*key == 0) return false;
  struct request r;
  request_start(&r, CHANGE_MAPPING, 1);
  put8(&r, *key);
  put8(&r, 4);
  put16(&r, 0);
  for (int i = 0; i < 4; i++) put32(&r, symbol);
  (void)x11_send(x, &r);
  k->borrowed[k->borrowing].symbol = symbol;
  k->borrowed[k->borrowing++].key = *key;
  return true;
}

bool keys_character(struct x11 *x, struct keys *k, uint32_t point, struct press *out, bool *fresh) {
  struct request r;
  struct bytes answer = {0};
  *fresh = false;
  if (!keys_read(x, k)) return false;
  request_start(&r, QUERY_POINTER, 0);
  put32(&r, x->root);
  bool good = x11_ask(x, &r, &answer);
  unsigned state = good ? get16(answer.data + 24) : 0;
  bytes_free(&answer);
  if (!good) return false;
  uint32_t symbol = symbol_of(point);
  /* A key is right in the first layout only. */
  if ((state & LAYOUT_BITS) == 0 && keys_find(k, symbol, out)) {
    bool letter = (symbol >= 'a' && symbol <= 'z') || (symbol >= 'A' && symbol <= 'Z') ||
                  (symbol >= 0xc0 && symbol <= 0xfe && symbol != 0xd7 && symbol != 0xf7);
    if (letter && (state & LOCK_BIT) != 0) out->shift = !out->shift;
    return true;
  }
  out->shift = false;
  uint8_t own = 0;
  *fresh = lend(x, k, symbol, &own);
  out->key = own;
  return own != 0;
}
