/*
 * The lines that keep a streaming child alive (L24b §5.6): `D####:<base64>`, `H0000`, `C0000`,
 * `T0000` and `K0000`, each ended by a line feed. Nothing in them is a command or a path.
 */
#ifndef KODA_FRAMES_H
#define KODA_FRAMES_H

#include <stdbool.h>
#include <stddef.h>

enum { FRAME_TEXT = 4096, FRAME_DATA_MAX = 3072 };

enum frame { FRAME_MORE, FRAME_DATA, FRAME_HEART, FRAME_CLOSE, FRAME_TERM, FRAME_KILL, FRAME_BAD };

struct frames {
  unsigned char line[FRAME_TEXT + 8];
  size_t have;
  bool closed;
};

/**
 * Takes bytes from `*at` until one frame is whole. `FRAME_MORE`: all of them are used. After
 * `FRAME_CLOSE` a data frame is bad. `data` has room for `FRAME_DATA_MAX` bytes.
 */
enum frame frames_next(struct frames *f, const unsigned char **at, size_t *len,
                       unsigned char *data, size_t *size);

#endif
