/* Says what changes in a few folders, as lines of JSON (L24b §5.30, `koda-winsup watch`). */
#ifndef KODA_WATCH_H
#define KODA_WATCH_H

#include "request.h"

/**
 * `{roots:["C:\\…"]}`, at most 32. `{"ready":true}` comes when no change can be missed any more, then
 * `{"root":0,"changes":[["add"|"remove"|"change","sub\\name"],…]}`. `{"root":0,"lost":true}`
 * says that changes came too fast and the folder has to be read again, and `{"root":0,"gone":true}`
 * that the folder is no more. It ends with the standard input.
 */
int watch(const struct request *r);

#endif
