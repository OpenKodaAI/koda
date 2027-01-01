/* The connections of `koda-netbridge`: bytes from a loopback port to a Unix socket and back. */
#ifndef KODA_NETBRIDGE_RELAY_H
#define KODA_NETBRIDGE_RELAY_H

#include <poll.h>
#include <stdbool.h>
#include <stddef.h>

enum { LINKS = 256, HOLD = 32768 };

/** One direction: read from one end, held, written to the other. */
struct flow {
  unsigned char held[HOLD];
  size_t from;
  size_t to;
  bool ended;
  bool closed;
};

struct link {
  int near;
  int far;
  bool joining;
  struct flow out;
  struct flow back;
};

struct relay {
  int listener;
  const char *socket_path;
  /** At most `LINKS`, and few enough that the process never runs out of descriptors. */
  size_t limit;
  struct link *links[LINKS];
};

/** Fills at most `2 * LINKS + 1` entries and returns their number. */
nfds_t relay_watch(const struct relay *r, struct pollfd *set);
void relay_step(struct relay *r, const struct pollfd *set, nfds_t count);

#endif
