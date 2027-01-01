#include "supervise.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

#include "../common/frames.h"
#include "../common/platform.h"
#include "tree.h"

enum { FAILED = 125, QUEUE = 16 * 1024 * 1024, SILENCE_MS = 10000, GRACE_MS = 2000 };

struct job {
  const char *stamp;
  const char *identity;
  const char *folder;
  char **command;
  pid_t leader;
  /** Where the program reads from, or -1. */
  int input;
  struct bytes waiting;
  bool closing;
  int64_t heard;
  /** When the group is killed after it was asked to end, or 0. */
  int64_t kill_at;
  struct timespec touched;
};

static int wake[2];

static void on_signal(int number) {
  int saved = errno;
  unsigned char byte = (unsigned char)number;
  ssize_t ignored = write(wake[1], &byte, 1);
  (void)ignored;
  errno = saved;
}

static bool listen_for_signals(void) {
  static const int numbers[] = {SIGCHLD, SIGHUP, SIGTERM, SIGINT};
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = on_signal;
  action.sa_flags = SA_RESTART;
  if (pipe(wake) != 0) return false;
  for (int i = 0; i < 2; i++)
    if (fcntl(wake[i], F_SETFD, FD_CLOEXEC) == -1 || fcntl(wake[i], F_SETFL, O_NONBLOCK) == -1)
      return false;
  for (size_t i = 0; i < sizeof numbers / sizeof *numbers; i++)
    if (sigaction(numbers[i], &action, NULL) != 0) return false;
  return true;
}

static bool options(struct job *j, int count, char **args) {
  int i = 0;
  for (; i + 1 < count && strcmp(args[i], "--") != 0; i += 2) {
    const char **to = strcmp(args[i], "--stamp") == 0      ? &j->stamp
                      : strcmp(args[i], "--identity") == 0 ? &j->identity
                      : strcmp(args[i], "--remove") == 0   ? &j->folder
                                                           : NULL;
    if (to == NULL || *to != NULL || !absolute_path(args[i + 1])) return false;
    *to = args[i + 1];
  }
  if (i + 1 >= count || strcmp(args[i], "--") != 0) return false;
  j->command = args + i + 1;
  return (j->stamp == NULL) == (j->identity == NULL);
}

/* The child waits until its group is recorded, so nothing runs that nobody knows of. */
static void child(const struct job *j, int go, int input) {
  char byte;
  ssize_t got;
  (void)signal(SIGPIPE, SIG_DFL);
  for (int number = 1; number < 32; number++)
    if (number == SIGHUP || number == SIGTERM || number == SIGINT || number == SIGCHLD)
      (void)signal(number, SIG_DFL);
  if (input != -1 && dup2(input, STDIN_FILENO) == -1) _exit(FAILED);
  while ((got = read(go, &byte, 1)) == -1 && errno == EINTR) {
  }
  if (got != 1) _exit(FAILED);
  (void)execvp(j->command[0], j->command);
  _exit(errno == ENOENT ? 127 : 126);
}

static bool note(const struct job *j) {
  char line[64];
  int64_t started;
  if (!tree_started(j->leader, &started)) return false;
  int len = snprintf(line, sizeof line, "%ld %lld\n", (long)j->leader, (long long)started);
  if (len <= 0 || len > 32) return false;
  int fd = j->identity == NULL ? STDERR_FILENO
                               : open(j->identity, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd == -1) return false;
  bool good = write(fd, line, (size_t)len) == len;
  if (fd != STDERR_FILENO) good = close(fd) == 0 && good;
  return good;
}

static bool launch(struct job *j) {
  int go[2];
  int input[2] = {-1, -1};
  bool piped = j->stamp == NULL;
  if (pipe(go) != 0 || (piped && pipe(input) != 0)) return false;
  for (int i = 0; i < 2; i++)
    if (fcntl(go[i], F_SETFD, FD_CLOEXEC) == -1 || (piped && fcntl(input[i], F_SETFD, FD_CLOEXEC) == -1))
      return false;
  j->leader = fork();
  if (j->leader == -1) return false;
  if (j->leader == 0) {
    (void)close(go[1]);
    if (piped ? setsid() == -1 : setpgid(0, 0) != 0) _exit(FAILED);
    child(j, go[0], input[0]);
  }
  (void)close(go[0]);
  if (piped) {
    (void)close(input[0]);
    j->input = input[1];
    if (fcntl(j->input, F_SETFL, O_NONBLOCK) == -1) return false;
    /* The child makes its own group. Nothing may signal that number before. */
    int64_t deadline = now_ms() + GRACE_MS;
    while (getpgid(j->leader) != j->leader)
      if (now_ms() >= deadline || usleep(200) != 0) return false;
  } else {
    (void)setpgid(j->leader, j->leader);
    (void)signal(SIGTTOU, SIG_IGN);
    if (isatty(STDIN_FILENO) && tcsetpgrp(STDIN_FILENO, j->leader) != 0) return false;
  }
  bool good = note(j) && write(go[1], "", 1) == 1;
  (void)close(go[1]);
  return good;
}

static void close_input(struct job *j) {
  if (j->input != -1) (void)close(j->input);
  j->input = -1;
  bytes_free(&j->waiting);
}

static void ask(struct job *j) {
  if (j->kill_at != 0) return;
  (void)kill(-j->leader, SIGTERM);
  j->kill_at = now_ms() + GRACE_MS;
}

/* False when the group has to be killed now. */
static bool frame(struct job *j) {
  static struct frames state;
  unsigned char block[8192];
  unsigned char data[FRAME_DATA_MAX];
  size_t size;
  ssize_t got = read(STDIN_FILENO, block, sizeof block);
  if (got == -1 && (errno == EINTR || errno == EAGAIN)) return true;
  if (got <= 0) {
    ask(j);
    return true;
  }
  const unsigned char *at = block;
  size_t len = (size_t)got;
  for (;;) {
    switch (frames_next(&state, &at, &len, data, &size)) {
      case FRAME_MORE: return true;
      case FRAME_DATA:
        if (j->input != -1 && !bytes_add(&j->waiting, data, size, QUEUE)) return false;
        break;
      case FRAME_HEART: j->heard = now_ms(); break;
      case FRAME_CLOSE: j->closing = true; break;
      case FRAME_TERM: (void)kill(-j->leader, SIGTERM); break;
      default: return false;
    }
  }
}

static void feed(struct job *j) {
  if (j->input != -1 && j->waiting.len > 0) {
    ssize_t put = write(j->input, j->waiting.data, j->waiting.len);
    if (put > 0) bytes_drop(&j->waiting, (size_t)put);
    else if (put == -1 && errno != EAGAIN && errno != EINTR) close_input(j);
  }
  if (j->closing && j->waiting.len == 0) close_input(j);
}

static void look_at_stamp(struct job *j) {
  struct stat now;
  if (stat(j->stamp, &now) != 0) {
    /* Whoever takes the file away wants the end, and a program can ignore a hangup. */
    if (errno == ENOENT && j->leader > 0) ask(j);
    return;
  }
#ifdef __linux__
  struct timespec time = now.st_mtim;
#else
  struct timespec time = now.st_mtimespec;
#endif
  if (time.tv_sec == j->touched.tv_sec && time.tv_nsec == j->touched.tv_nsec) return;
  j->touched = time;
  j->heard = now_ms();
}

/* True once the leader has ended. It is not waited for, so its number stays taken. */
static bool ended(const struct job *j, int *code) {
  siginfo_t info;
  memset(&info, 0, sizeof info);
  if (waitid(P_PID, (id_t)j->leader, &info, WEXITED | WNOHANG | WNOWAIT) != 0 || info.si_pid == 0)
    return false;
  *code = info.si_code == CLD_EXITED ? info.si_status : 128 + info.si_status;
  return true;
}

static int watch(struct job *j) {
  bool open = j->stamp == NULL;
  int code;
  for (;;) {
    int64_t now = now_ms();
    if (ended(j, &code)) return code;
    if (j->stamp != NULL) look_at_stamp(j);
    if (now - j->heard >= SILENCE_MS) ask(j);
    if (j->kill_at != 0 && now >= j->kill_at) return FAILED;
    feed(j);
    struct pollfd set[3] = {{wake[0], POLLIN, 0},
                            {open ? STDIN_FILENO : -1, POLLIN, 0},
                            {j->input, j->waiting.len > 0 ? POLLOUT : 0, 0}};
    int64_t left = j->kill_at == 0 ? 1000 : j->kill_at - now;
    if (poll(set, 3, left > 1000 ? 1000 : (int)left) < 0 && errno != EINTR) return FAILED;
    unsigned char number;
    while (read(wake[0], &number, 1) == 1)
      if (number != SIGCHLD) ask(j);
    if (open && set[1].revents != 0) {
      if (!frame(j)) return FAILED;
      open = j->kill_at == 0;
    }
    if (j->input != -1 && (set[2].revents & POLLERR) != 0) close_input(j);
  }
}

/* The files of one folder and the folder. It has no folders in it and is no link. */
static void remove_folder(const char *path) {
  int fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  DIR *all = fd == -1 ? NULL : fdopendir(fd);
  struct dirent *entry;
  if (all == NULL) return;
  while ((entry = readdir(all)) != NULL)
    if (strcmp(entry->d_name, ".") != 0 && strcmp(entry->d_name, "..") != 0)
      (void)unlinkat(fd, entry->d_name, 0);
  (void)closedir(all);
  (void)rmdir(path);
}

/* The session of the terminal, when it was opened for this one command: this process leads it, or
 * the shell that has started it. A terminal that has hung up tells nobody its session. */
static pid_t terminal_session(void) {
  pid_t session = getsid(0);
  return tcgetsid(STDIN_FILENO) == session && (session == getpid() || session == getppid()) ? session : 0;
}

int supervise(int count, char **args) {
  struct job j;
  int code = FAILED;
  memset(&j, 0, sizeof j);
  j.input = -1;
  if (!options(&j, count, args)) return 2;
  tree_adopt();
  j.heard = now_ms();
  if (j.stamp != NULL) look_at_stamp(&j);
  if (listen_for_signals()) {
    pid_t terminal = j.stamp == NULL ? 0 : terminal_session();
    bool started = launch(&j);
    if (started) code = watch(&j);
    if (j.leader > 0) tree_end(j.leader, j.stamp == NULL ? j.leader : terminal);
  }
  close_input(&j);
  if (j.folder != NULL) remove_folder(j.folder);
  return code;
}
