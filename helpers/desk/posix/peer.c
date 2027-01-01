#include "peer.h"

#include "../view.h"

/* Only called when there is something, so it waits for nothing. A deadline of the next millisecond
   could pass before the read, and the peer would count as gone. */
enum { READ_MS = 1000 };

long peer_read(struct peer *p, void *into, size_t len) {
  return socket_read(p->in, into, len, now_ms() + READ_MS);
}
bool peer_write(struct peer *p, const void *from, size_t len, int64_t deadline) {
  return socket_write(p->out, from, len, deadline);
}
