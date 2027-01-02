/*
 * The client of the runtime bridge (L05 §5.14.2, L24b §5.31). It asks the peer for a proof of the
 * key before it sends a request, and it believes an answer only with the right MAC. One connection
 * carries one request, as in `src/core/provider-net/runtime-bridge/client.ts`.
 */
#ifndef KODA_BRIDGE_H
#define KODA_BRIDGE_H

#include "../common/platform.h"
#include "../common/sha256.h"
#include "aside.h"

enum { BRIDGE_REQUEST = 1048576, BRIDGE_ANSWER = 8388608, BRIDGE_PROCESS_ID = 128 };

struct bridge {
  /** One of the two. */
  const char *path;
  uint16_t port;
  char process_id[BRIDGE_PROCESS_ID + 1];
  unsigned char key[SHA256_SIZE];
};

/** Reads `<process id>.<key as base64url>`. */
bool bridge_token(struct bridge *b, const char *text, size_t len);
/** Sends one body to `/mcp` or `/pre-tool-use` and waits for its proved answer. `own` can cut it. */
bool bridge_send(const struct bridge *b, const char *path, const struct bytes *body,
                 struct bytes *answer, struct line *own);

#endif
