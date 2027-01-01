#include "names.h"

#include <stdlib.h>
#include <string.h>

/* Other names are the ones that models and people write. */
static const struct {
  const char *names;
  uint32_t symbol;
} NAMES[] = {
    {" backspace ", 0xff08},
    {" tab ", KEY_TAB},
    {" enter return kp_enter ", KEY_ENTER},
    {" escape esc ", 0xff1b},
    {" delete del ", 0xffff},
    {" home ", 0xff50},
    {" left arrowleft ", 0xff51},
    {" up arrowup ", 0xff52},
    {" right arrowright ", 0xff53},
    {" down arrowdown ", 0xff54},
    {" pageup page_up prior ", 0xff55},
    {" pagedown page_down next ", 0xff56},
    {" end ", 0xff57},
    {" printscreen print ", 0xff61},
    {" insert ins ", 0xff63},
    {" menu ", 0xff67},
    {" capslock caps_lock ", 0xffe5},
    {" shift ", KEY_SHIFT},
    {" control ctrl ", 0xffe3},
    {" alt option opt ", 0xffe9},
    {" right_alt altgr ", 0xffea},
    {" command cmd meta super super_l win windows ", 0xffeb},
    {" space ", ' '},
    {" plus ", '+'},
    {" minus ", '-'},
    {" comma ", ','},
    {" period ", '.'},
    {" slash ", '/'},
};

uint32_t key_named(const char *name) {
  char around[40];
  size_t len = strlen(name);
  if (len == 1 && name[0] > ' ' && name[0] <= '~') {
    bool capital = name[0] >= 'A' && name[0] <= 'Z';
    return (uint32_t)(capital ? name[0] + 32 : name[0]);
  }
  if (len == 0 || len > 32 || strchr(name, ' ') != NULL) return 0;
  if (name[0] == 'f' && len <= 3 && strspn(name + 1, "0123456789") == len - 1) {
    long number = strtol(name + 1, NULL, 10);
    return number >= 1 && number <= 24 ? (uint32_t)(KEY_F1 + number - 1) : 0;
  }
  around[0] = ' ';
  memcpy(around + 1, name, len);
  memcpy(around + 1 + len, " ", 2);
  for (size_t i = 0; i < sizeof NAMES / sizeof *NAMES; i++)
    if (strstr(NAMES[i].names, around) != NULL) return NAMES[i].symbol;
  return 0;
}

