#include "../common/platform.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

int main(int count, char **args) { return helper(count, args); }

bool platform_start(void) {
  for (int fd = 0; fd <= 2; fd++)
    if (fcntl(fd, F_GETFD) == -1) return false;
  return signal(SIGPIPE, SIG_IGN) != SIG_ERR;
}

int64_t now_ms(void) {
  struct timespec now;
  if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) abort();
  return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

bool random_bytes(void *out, size_t len) {
  int fd = open("/dev/urandom", O_RDONLY | O_CLOEXEC);
  if (fd == -1) return false;
  size_t done = 0;
  while (done < len) {
    ssize_t got = read(fd, (unsigned char *)out + done, len - done);
    if (got > 0) done += (size_t)got;
    else if (got == 0 || errno != EINTR) break;
  }
  (void)close(fd);
  return done == len;
}

/* True when `fd` can go on before the deadline. An error on it counts: the call then reports it. */
static bool ready(int fd, short event, int64_t deadline) {
  for (;;) {
    int wait = -1;
    if (deadline > 0) {
      int64_t left = deadline - now_ms();
      if (left <= 0) return false;
      wait = left > INT_MAX ? INT_MAX : (int)left;
    }
    struct pollfd p = {fd, event, 0};
    int n = poll(&p, 1, wait);
    if (n > 0) return (p.revents & POLLNVAL) == 0;
    if (n < 0 && errno != EINTR) return false;
  }
}

static bool quiet(int fd) {
  int flags = fcntl(fd, F_GETFL);
  return flags != -1 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) != -1 &&
         fcntl(fd, F_SETFD, FD_CLOEXEC) != -1;
}

static sock joined(int domain, const struct sockaddr *to, socklen_t size, int64_t deadline) {
  int fd = socket(domain, SOCK_STREAM, 0);
  int failure = 0;
  socklen_t len = sizeof failure;
  if (fd == -1) return NO_SOCKET;
  if (quiet(fd)) {
    if (connect(fd, to, size) == 0) return fd;
    if ((errno == EINPROGRESS || errno == EINTR) && ready(fd, POLLOUT, deadline) &&
        getsockopt(fd, SOL_SOCKET, SO_ERROR, &failure, &len) == 0 && failure == 0)
      return fd;
  }
  (void)close(fd);
  return NO_SOCKET;
}

sock connect_port(uint16_t port, int64_t deadline) {
  struct sockaddr_in to;
  memset(&to, 0, sizeof to);
  to.sin_family = AF_INET;
  to.sin_port = htons(port);
  to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  return joined(AF_INET, (const struct sockaddr *)&to, sizeof to, deadline);
}

sock connect_path(const char *path, int64_t deadline) {
  struct sockaddr_un to;
  size_t len = strlen(path);
  memset(&to, 0, sizeof to);
  if (!absolute_path(path) || len >= sizeof to.sun_path) return NO_SOCKET;
  to.sun_family = AF_UNIX;
  memcpy(to.sun_path, path, len);
  return joined(AF_UNIX, (const struct sockaddr *)&to, sizeof to, deadline);
}

void close_socket(sock s) {
  if (s != NO_SOCKET) (void)close(s);
}

static long take(int fd, void *into, size_t len, int64_t deadline) {
  for (;;) {
    if (!ready(fd, POLLIN, deadline)) return -1;
    ssize_t got = read(fd, into, len);
    if (got >= 0) return (long)got;
    if (errno != EINTR && errno != EAGAIN) return -1;
  }
}

static bool give(int fd, const void *from, size_t len, int64_t deadline) {
  const unsigned char *at = from;
  while (len > 0) {
    if (!ready(fd, POLLOUT, deadline)) return false;
    /* A blocking pipe takes what fits only when the piece is no larger than PIPE_BUF. */
    ssize_t put = write(fd, at, len > 512 ? 512 : len);
    if (put > 0) {
      at += put;
      len -= (size_t)put;
    } else if (put == 0 || (errno != EINTR && errno != EAGAIN)) {
      return false;
    }
  }
  return true;
}

long socket_read(sock s, void *into, size_t len, int64_t deadline) {
  return take(s, into, len, deadline);
}

bool socket_write(sock s, const void *from, size_t len, int64_t deadline) {
  return give(s, from, len, deadline);
}

long input_read(void *into, size_t len) { return take(STDIN_FILENO, into, len, 0); }

bool output_write(const void *from, size_t len, int64_t deadline) {
  return give(STDOUT_FILENO, from, len, deadline);
}

bool absolute_path(const char *path) { return path[0] == '/' && strlen(path) <= 4096; }

static bool mine(const struct stat *s) {
  return s->st_uid == getuid() && (s->st_mode & (S_IRWXG | S_IRWXO)) == 0;
}

static bool same_file(const struct stat *a, const struct stat *b) {
  return a->st_dev == b->st_dev && a->st_ino == b->st_ino && a->st_size == b->st_size &&
         a->st_mtime == b->st_mtime && a->st_ctime == b->st_ctime;
}

/* The name leads to this very file, through no link, in a folder of this user alone. */
static bool named(const char *path, struct stat *at) {
  char *real = realpath(path, NULL);
  char *parent = strdup(path);
  char *slash = parent == NULL ? NULL : strrchr(parent, '/');
  struct stat folder;
  bool good = false;
  if (real != NULL && slash != NULL && slash != parent && strcmp(real, path) == 0) {
    *slash = '\0';
    good = lstat(parent, &folder) == 0 && S_ISDIR(folder.st_mode) && mine(&folder) &&
           lstat(path, at) == 0 && S_ISREG(at->st_mode) && mine(at) && at->st_nlink == 1;
  }
  free(parent);
  free(real);
  return good;
}

bool read_private_file(const char *path, struct bytes *into, size_t limit) {
  struct stat first;
  struct stat open_file;
  struct stat last;
  unsigned char part[256];
  bool good = false;
  if (!absolute_path(path) || !named(path, &first) || (uint64_t)first.st_size > limit) return false;
  int fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd == -1) return false;
  if (fstat(fd, &open_file) == 0 && S_ISREG(open_file.st_mode) && same_file(&first, &open_file)) {
    ssize_t got;
    while ((got = read(fd, part, sizeof part)) > 0 &&
           bytes_add(into, part, (size_t)got, limit)) {
    }
    good = got == 0 && into->len == (size_t)first.st_size && named(path, &last) &&
           same_file(&first, &last);
  }
  wipe(part, sizeof part);
  (void)close(fd);
  return good;
}
