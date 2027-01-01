/* The little of HTTP/1.1 that the bridge speaks: a POST and its answer on a kept connection. */
#ifndef KODA_HTTP_H
#define KODA_HTTP_H

#include "../common/platform.h"

struct http {
  sock to;
  /** Bytes that came after the last answer. */
  struct bytes ahead;
};

/**
 * Sends `body` and reads an answer with status 200 or 202 and at most `limit` bytes. With `auth`,
 * the request carries it, `auth_back` gets the 43 characters of the answer's header, and the peer
 * may lift the deadline with `102 Processing` while a person decides.
 */
bool http_post(struct http *h, const char *path, const char *auth, const struct bytes *body,
               struct bytes *answer, char *auth_back, size_t limit, int64_t deadline);

#endif
