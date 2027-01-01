/* The names of keys that a chord has, as the numbers that X gives them. `win32/` and `mac/` read them too. */
#ifndef KODA_DESK_NAMES_H
#define KODA_DESK_NAMES_H

#include <stdbool.h>
#include <stdint.h>

enum { KEY_TAB = 0xff09, KEY_ENTER = 0xff0d, KEY_F1 = 0xffbe, KEY_SHIFT = 0xffe1 };

/** An ASCII character is its own number. 0: no key has this name. */
uint32_t key_named(const char *name);

#endif
