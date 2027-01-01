#include "relay.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static bool blocked(void) { return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR; }

/* Starts the way to the socket. It ends the link when nobody listens there. */
static int reach(const char *path, bool *joining) {
  struct sockaddr_un to;
  memset(&to, 0, sizeof to);
  to.sun_family = AF_UNIX;
  memcpy(to.sun_path, path, strlen(path));
  int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
  if (fd == -1) return -1;
  *joining = false;
  if (connect(fd, (const struct sockaddr *)&to, sizeof to) == 0) return fd;
  if (errno == EINPROGRESS) {
    *joining = true;
    return fd;
  }
  (void)close(fd);
  return -1;
}

static void end(struct relay *r, size_t i) {
  (void)close(r->links[i]->near);
  (void)close(r->links[i]->far);
  free(r->links[i]);
  r->links[i] = NULL;
}

static void admit(struct relay *r) {
  size_t slot = 0;
  while (slot < r->limit && r->links[slot] != NULL) slot++;
  if (slot == r->limit) return;
  int near = accept4(r->listener, NULL, NULL, SOCK_NONBLOCK | SOCK_CLOEXEC);
  if (near == -1) return;
  struct link *l = calloc(1, sizeof *l);
  if (l != NULL && (l->far = reach(r->socket_path, &l->joining)) != -1) {
    l->near = near;
    r->links[slot] = l;
    return;
  }
  free(l);
  (void)close(near);
}

/* Moves what it can. False when the link broke. */
static bool move(struct flow *f, int from, int to) {
  if (f->from == f->to && !f->ended) {
    ssize_t got = recv(from, f->held, sizeof f->held, 0);
    if (got > 0) {
      f->from = 0;
      f->to = (size_t)got;
    } else if (got == 0) {
      f->ended = true;
    } else if (!blocked()) {
      return false;
    }
  }
  if (f->from < f->to) {
    ssize_t put = send(to, f->held + f->from, f->to - f->from, MSG_NOSIGNAL);
    if (put > 0) f->from += (size_t)put;
    else if (put < 0 && !blocked()) return false;
  }
  if (f->ended && f->from == f->to && !f->closed) {
    f->closed = true;
    return shutdown(to, SHUT_WR) == 0 || errno == ENOTCONN;
  }
  return true;
}

static bool joined(struct link *l) {
  int failure = 0;
  socklen_t len = sizeof failure;
  l->joining = false;
  return getsockopt(l->far, SOL_SOCKET, SO_ERROR, &failure, &len) == 0 && failure == 0;
}

/* A flow waits for its reader while it holds nothing, and for its writer while it holds bytes. */
static short wants(const struct flow *in, const struct flow *out) {
  short events = 0;
  if (in->from == in->to && !in->ended) events |= POLLIN;
  if (out->from < out->to) events |= POLLOUT;
  return events;
}

nfds_t relay_watch(const struct relay *r, struct pollfd *set) {
  nfds_t count = 0;
  bool room = false;
  for (size_t i = 0; i < r->limit; i++) {
    const struct link *l = r->links[i];
    if (l == NULL) {
      room = true;
      continue;
    }
    short near = l->joining ? 0 : wants(&l->out, &l->back);
    short far = l->joining ? POLLOUT : wants(&l->back, &l->out);
    /* A socket without a wish still reports a hang-up, again and again, so it stays out. */
    set[count++] = (struct pollfd){near != 0 ? l->near : -1, near, 0};
    set[count++] = (struct pollfd){far != 0 ? l->far : -1, far, 0};
  }
  set[count++] = (struct pollfd){room ? r->listener : -1, POLLIN, 0};
  return count;
}

void relay_step(struct relay *r, const struct pollfd *set, nfds_t count) {
  nfds_t at = 0;
  for (size_t i = 0; i < r->limit; i++) {
    struct link *l = r->links[i];
    if (l == NULL) continue;
    bool active = set[at].revents != 0 || set[at + 1].revents != 0;
    at += 2;
    if (!active) continue;
    if ((l->joining && !joined(l)) || !move(&l->out, l->near, l->far) ||
        !move(&l->back, l->far, l->near) || (l->out.closed && l->back.closed))
      end(r, i);
  }
  if (set[count - 1].revents != 0) admit(r);
}
