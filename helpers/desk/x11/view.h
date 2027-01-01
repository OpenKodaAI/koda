#ifndef KODA_DESK_X11_VIEW_H
#define KODA_DESK_X11_VIEW_H

#include "../posix/peer.h"
#include "../view.h"
#include "keys.h"
#include "sign.h"

struct view {
  struct x11 x;
  struct keys keys;
  struct sign sign;
};

#endif
