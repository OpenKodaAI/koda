/* The place of a reader in JSON text. Only `cursor.c` and `json.c` use it. */
#ifndef KODA_CURSOR_H
#define KODA_CURSOR_H

#include <stdint.h>

#include "json.h"

struct cursor {
  const unsigned char *at;
  const unsigned char *end;
};

struct cursor over(struct span text);
void space(struct cursor *c);
bool take(struct cursor *c, char wanted);
/** The next character inside a string. A lone surrogate from an escape stands for itself. */
bool character(struct cursor *c, uint32_t *point);
bool string(struct cursor *c);
bool value(struct cursor *c);

#endif
