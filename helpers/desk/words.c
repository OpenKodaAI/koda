#include "words.h"

static const char *const ACTIONS[][3] = {
    {"observe", "Looks", "Olha"},
    {"pointer", "Uses the pointer", "Usa o ponteiro"},
    {"keyboard", "Types", "Digita"},
    {"system", "Uses the system", "Usa o sistema"},
};

const char *words_uses(bool portuguese) {
  return portuguese ? "est\xc3\xa1 usando este computador" : "is using this computer";
}
const char *words_stop(bool portuguese) { return portuguese ? "Parar" : "Stop"; }

const char *words_action(struct span action, bool portuguese) {
  for (size_t i = 0; i < sizeof ACTIONS / sizeof *ACTIONS; i++)
    if (json_is(action, ACTIONS[i][0])) return ACTIONS[i][portuguese ? 2 : 1];
  return NULL;
}

uint32_t next_point(const unsigned char **at) {
  uint32_t point = *(*at)++;
  if (point < 0x80) return point;
  unsigned more = point >= 0xf0 ? 3 : point >= 0xe0 ? 2 : 1;
  point &= 0x3fu >> more;
  while (more-- > 0 && (**at & 0xc0) == 0x80) point = point << 6 | (*(*at)++ & 0x3f);
  return point;
}
