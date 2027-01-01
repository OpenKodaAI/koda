/* The words of the sign, in UTF-8. They are the ones of the desktop, `computer.desktop.*`. */
#ifndef KODA_DESK_WORDS_H
#define KODA_DESK_WORDS_H

#include "../common/json.h"

enum { AGENT_SHOWN = 40, ACTION_SHOWN = 20 };

const char *words_uses(bool portuguese);
const char *words_stop(bool portuguese);
/** `observe`, `pointer`, `keyboard` or `system`. Null for another word. */
const char *words_action(struct span action, bool portuguese);
/** Reads one character of checked UTF-8. */
uint32_t next_point(const unsigned char **at);

#endif
