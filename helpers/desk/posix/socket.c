#include "socket.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#include "../desk.h"

enum { TOKEN_MIN = 32, TOKEN_MAX = 128, TOKEN_MS = 2000, ALONE_MS = 60000 };
enum { THERE_MS = 15000, CARRY_MS = 10000, PART = 65536 };

volatile sig_atomic_t desk_ended = 0;
static void end(int signal_number) {
  (void)signal_number;
  desk_ended = 1;
}

bool desk_signals(void) {
  struct sigaction one;
  memset(&one, 0, sizeof one);
  one.sa_handler = end;
  static const int SIGNALS[] = {SIGHUP, SIGINT, SIGTERM};
  for (size_t i = 0; i < 3; i++)
    if (sigaction(SIGNALS[i], &one, NULL) != 0) return false;
  return true;
}

bool desk_no_wait(int fd) {
  int flags = fcntl(fd, F_GETFL);
  return flags != -1 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) != -1;
}

static bool ours(int fd) { return fcntl(fd, F_SETFD, FD_CLOEXEC) != -1 && desk_no_wait(fd); }

static bool address(const char *path, struct sockaddr_un *at) {
  size_t len = strlen(path);
  memset(at, 0, sizeof *at);
  if (path[0] != '/' || len >= sizeof at->sun_path) return false;
  at->sun_family = AF_UNIX;
  memcpy(at->sun_path, path, len);
  return true;
}

static int listen_at(const char *path) {
  struct sockaddr_un at;
  struct stat s;
  if (!address(path, &at)) return -1;
  /* What another start left behind. Anything that is no socket of this user stays. */
  if (lstat(path, &s) == 0 && (!S_ISSOCK(s.st_mode) || s.st_uid != getuid() || unlink(path) != 0))
    return -1;
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd == -1) return -1;
  mode_t before = umask(0177);
  bool good = ours(fd) && bind(fd, (const struct sockaddr *)&at, sizeof at) == 0 && listen(fd, 4) == 0;
  (void)umask(before);
  if (good) return fd;
  (void)close(fd);
  return -1;
}

static bool same_user(int fd) {
#ifdef __APPLE__
  uid_t user;
  gid_t group;
  return getpeereid(fd, &user, &group) == 0 && user == getuid();
#else
  struct ucred peer;
  socklen_t size = sizeof peer;
  return getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &size) == 0 && peer.uid == getuid();
#endif
}

/* The first line of a peer is the token, and nothing is answered to another one. */
static bool admitted(int fd, const struct bytes *token) {
  unsigned char said[TOKEN_MAX + 1];
  size_t have = 0;
  int64_t deadline = now_ms() + TOKEN_MS;
  bool good = same_user(fd);
  while (good && have < token->len + 1) {
    long got = socket_read(fd, said + have, token->len + 1 - have, deadline);
    if (got <= 0) good = false;
    else have += (size_t)got;
  }
  good = good && said[token->len] == '\n' && same_bytes(said, token->data, token->len);
  wipe(said, sizeof said);
  return good;
}

static bool token_in(const char *path, struct bytes *token) {
  return read_private_file(path, token, TOKEN_MAX) && token->len >= TOKEN_MIN;
}

int desk_listen(const char *path, const char *token_path, int (*serve_peer)(int in, int out)) {
  struct bytes token = {0};
  bool good = token_in(token_path, &token);
  int listener = good ? listen_at(path) : -1;
  if (listener == -1) {
    bytes_free(&token);
    return good ? NO_SOCKET_MADE : WRONG_USE;
  }
  int64_t since = now_ms();
  while (!desk_ended && now_ms() - since < ALONE_MS) {
    struct pollfd p = {listener, POLLIN, 0};
    if (poll(&p, 1, 1000) <= 0) continue;
    int peer = accept(listener, NULL, NULL);
    if (peer == -1) continue;
    if (ours(peer) && admitted(peer, &token)) {
      (void)serve_peer(peer, peer);
      since = now_ms();
    }
    (void)close(peer);
  }
  (void)unlink(path);
  (void)close(listener);
  bytes_free(&token);
  return 0;
}

/* The one that listens needs a moment to start. */
static int reach(const char *path) {
  struct sockaddr_un at;
  int64_t until = now_ms() + THERE_MS;
  static const struct timespec SOON = {0, 50 * 1000 * 1000};
  if (!address(path, &at)) return -1;
  while (!desk_ended && now_ms() < until) {
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd == -1) return -1;
    if (connect(fd, (const struct sockaddr *)&at, sizeof at) == 0 && ours(fd) && same_user(fd)) return fd;
    (void)close(fd);
    (void)nanosleep(&SOON, NULL);
  }
  return -1;
}

static bool carry(int from, int to, unsigned char *part) {
  /* `poll` said that there is something, so this waits for nothing. A deadline of the next
     millisecond could pass before the read, and that would be the end of the connection. */
  long got = socket_read(from, part, PART, now_ms() + CARRY_MS);
  bool good = got > 0 && socket_write(to, part, (size_t)got, now_ms() + CARRY_MS);
  if (got > 0) wipe(part, (size_t)got);
  return good;
}

int desk_connect(const char *path, const char *token_path) {
  static unsigned char part[PART];
  struct bytes token = {0};
  int fd = -1;
  bool good = token_in(token_path, &token) && desk_no_wait(STDIN_FILENO);
  if (good) fd = reach(path);
  good = good && bytes_add(&token, "\n", 1, TOKEN_MAX + 1);
  bool said = fd != -1 && good && socket_write(fd, token.data, token.len, now_ms() + TOKEN_MS);
  bytes_free(&token);
  if (!said) {
    if (fd != -1) (void)close(fd);
    return good ? NO_SOCKET_MADE : WRONG_USE;
  }
  struct pollfd both[2] = {{STDIN_FILENO, POLLIN, 0}, {fd, POLLIN, 0}};
  while (!desk_ended) {
    int n = poll(both, 2, 1000);
    if (n < 0 && errno != EINTR) break;
    if (n <= 0) continue;
    if (both[1].revents != 0 && !carry(fd, STDOUT_FILENO, part)) break;
    /* The end of whoever asks is the end of the connection, and so of every key. */
    if (both[0].revents != 0 && !carry(STDIN_FILENO, fd, part)) break;
  }
  (void)close(fd);
  return 0;
}
