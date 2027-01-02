#include "aside.h"

#include <stdlib.h>

#ifdef _WIN32
#include <windows.h>
#else
#include <pthread.h>
#include <sys/socket.h>
#include <unistd.h>
#endif

/* The reader of JSON goes 512 levels deep, and musl gives a thread only 128 KiB. */
enum { STACK = 1048576 };

struct start {
  void (*job)(void *);
  void *with;
};

static void begin(struct start *given) {
  struct start own = *given;
  free(given);
  own.job(own.with);
}

#ifdef _WIN32
static SRWLOCK locks[ASIDE_LOCKS] = {SRWLOCK_INIT, SRWLOCK_INIT};
static CONDITION_VARIABLE changed = CONDITION_VARIABLE_INIT;

void aside_take(enum aside_lock which) { AcquireSRWLockExclusive(&locks[which]); }
void aside_give(enum aside_lock which) { ReleaseSRWLockExclusive(&locks[which]); }
void aside_wait(void) {
  (void)SleepConditionVariableSRW(&changed, &locks[ASIDE_CALLS], INFINITE, 0);
}
void aside_wake(void) { WakeAllConditionVariable(&changed); }
void aside_leave(int code) { TerminateProcess(GetCurrentProcess(), (UINT)code); }
static void end_socket(sock s) { (void)shutdown(s, SD_BOTH); }

static DWORD WINAPI enter(void *given) {
  begin(given);
  return 0;
}

static bool thread(struct start *given) {
  HANDLE made = CreateThread(NULL, STACK, enter, given, STACK_SIZE_PARAM_IS_A_RESERVATION, NULL);
  if (made == NULL) return false;
  (void)CloseHandle(made);
  return true;
}
#else
static pthread_mutex_t locks[ASIDE_LOCKS] = {PTHREAD_MUTEX_INITIALIZER, PTHREAD_MUTEX_INITIALIZER};
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;

void aside_take(enum aside_lock which) {
  if (pthread_mutex_lock(&locks[which]) != 0) abort();
}
void aside_give(enum aside_lock which) {
  if (pthread_mutex_unlock(&locks[which]) != 0) abort();
}
void aside_wait(void) {
  if (pthread_cond_wait(&changed, &locks[ASIDE_CALLS]) != 0) abort();
}
void aside_wake(void) { (void)pthread_cond_broadcast(&changed); }
void aside_leave(int code) { _exit(code); }
static void end_socket(sock s) { (void)shutdown(s, SHUT_RDWR); }

static void *enter(void *given) {
  begin(given);
  return NULL;
}

static bool thread(struct start *given) {
  pthread_attr_t how;
  pthread_t made;
  if (pthread_attr_init(&how) != 0) return false;
  bool good = pthread_attr_setdetachstate(&how, PTHREAD_CREATE_DETACHED) == 0 &&
              pthread_attr_setstacksize(&how, STACK) == 0 &&
              pthread_create(&made, &how, enter, given) == 0;
  (void)pthread_attr_destroy(&how);
  return good;
}
#endif

bool aside_run(void (*job)(void *), void *with) {
  struct start *given = malloc(sizeof *given);
  if (given == NULL) return false;
  given->job = job;
  given->with = with;
  if (thread(given)) return true;
  free(given);
  return false;
}

bool line_open(struct line *l, sock to) {
  aside_take(ASIDE_CALLS);
  bool good = to != NO_SOCKET && !l->cut;
  if (good) l->to = to;
  aside_give(ASIDE_CALLS);
  if (!good) close_socket(to);
  return good;
}

void line_close(struct line *l) {
  aside_take(ASIDE_CALLS);
  close_socket(l->to);
  l->to = NO_SOCKET;
  aside_give(ASIDE_CALLS);
}

void line_cut(struct line *l) {
  l->cut = true;
  if (l->to != NO_SOCKET) end_socket(l->to);
}

bool line_was_cut(struct line *l) {
  aside_take(ASIDE_CALLS);
  bool cut = l->cut;
  aside_give(ASIDE_CALLS);
  return cut;
}
