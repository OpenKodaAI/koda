#ifndef KODA_DESK_QOI_H
#define KODA_DESK_QOI_H

#include <stdint.h>

#include "../common/bytes.h"

/** Pixels of blue, green, red and one byte that means nothing. False when memory is short. */
bool qoi_write(const unsigned char *pixels, uint32_t width, uint32_t height, struct bytes *file);

#endif
