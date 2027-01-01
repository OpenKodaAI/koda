/* The keys of the display: which one has a character, and the ones that hold while others go down. */
#ifndef KODA_DESK_KEYS_H
#define KODA_DESK_KEYS_H

#include "../view.h"
#include "x11.h"

enum { KEYS = 256, BORROWED = 16 };

struct keys {
  bool known;
  /** The first two symbols of each key in the first layout. */
  uint32_t plain[KEYS];
  uint32_t shifted[KEYS];
  uint8_t spare[KEYS];
  size_t spares;
  /** Free keys that have a character for now, the one used last at the end. */
  struct {
    uint32_t symbol;
    uint8_t key;
  } borrowed[BORROWED];
  size_t borrowing;
};

/** Reads the keyboard again when it changed. False: the server has gone. */
bool keys_read(struct x11 *x, struct keys *k);
bool keys_find(const struct keys *k, uint32_t symbol, struct press *out);
/** The key of a character, on a key of its own when no key has it. `fresh`: it was changed now. */
bool keys_character(struct x11 *x, struct keys *k, uint32_t point, struct press *out, bool *fresh);
/** The symbol of a character (keysymdef.h). */
uint32_t symbol_of(uint32_t point);

#endif
