/* The screens of the display and their pictures. */
#ifndef KODA_DESK_SCREEN_H
#define KODA_DESK_SCREEN_H

#include "../view.h"
#include "x11.h"

/** The number of screens, at least one. 0: the server has gone. */
size_t screens_now(struct x11 *x, struct screen out[SCREENS_MAX]);
/** Asks the server to say when a screen comes, goes or changes its size. */
void screens_watch(struct x11 *x);
/** The picture of a rectangle of the display as a QOI file (qoiformat.org). */
bool screen_picture(struct x11 *x, const struct screen *of, struct bytes *file);

#endif
