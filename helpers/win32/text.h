/* Windows takes UTF-16 and everything else here is UTF-8. */
#ifndef KODA_TEXT_H
#define KODA_TEXT_H

#include <stddef.h>
#include <wchar.h>

/** Both allocate, and return NULL for text that is not valid. */
char *narrow(const wchar_t *wide);
wchar_t *widen(const char *text);

#endif
