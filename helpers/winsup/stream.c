#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../common/frames.h"
#include "../common/platform.h"
#include "run.h"

/* The same budget as the supervisors of POSIX hosts: 10 s of silence, 2 s to end, 3 s of delay. */
enum { ENDED_BY_US = 125, QUEUE = 16 * 1024 * 1024, SILENCE_MS = 10000, GRACE_MS = 2000 };

/* Four threads share this: the frames, the input of the program, the clock and the main one. */
struct stream {
  struct child child;
  HANDLE input;
  wchar_t *stamp;
  CRITICAL_SECTION lock;
  CONDITION_VARIABLE changed;
  struct bytes waiting;
  bool closing;
  bool lost;
  bool ended;
  volatile LONG64 heard;
};

static void end_now(struct stream *s) {
  s->ended = true;
  child_end(&s->child, ENDED_BY_US);
}

static void lose(struct stream *s) {
  EnterCriticalSection(&s->lock);
  s->lost = true;
  LeaveCriticalSection(&s->lock);
}

static DWORD WINAPI feed(void *given) {
  struct stream *s = given;
  char part[16384];
  for (;;) {
    EnterCriticalSection(&s->lock);
    while (s->waiting.len == 0 && !s->closing) (void)SleepConditionVariableCS(&s->changed, &s->lock, INFINITE);
    size_t len = s->waiting.len < sizeof part ? s->waiting.len : sizeof part;
    memcpy(part, s->waiting.data, len);
    bytes_drop(&s->waiting, len);
    LeaveCriticalSection(&s->lock);
    if (len == 0) break;
    DWORD put = 0;
    for (size_t at = 0; at < len; at += put)
      if (!WriteFile(s->input, part + at, (DWORD)(len - at), &put, NULL)) {
        /* The program reads no more. What still comes for it is dropped. */
        EnterCriticalSection(&s->lock);
        s->closing = true;
        LeaveCriticalSection(&s->lock);
        len = 0;
        break;
      }
    if (len == 0) break;
  }
  wipe(part, sizeof part);
  (void)CloseHandle(s->input);
  return 0;
}

/* False when the frames are not those of the desktop, or too many wait for the program. */
static bool take(struct stream *s, struct frames *f, const unsigned char *at, size_t len) {
  unsigned char data[FRAME_DATA_MAX];
  size_t size;
  bool good = true;
  while (good) {
    switch (frames_next(f, &at, &len, data, &size)) {
      case FRAME_MORE: return true;
      case FRAME_HEART: (void)InterlockedExchange64(&s->heard, now_ms()); break;
      case FRAME_TERM: child_ask(s->child.pid, false); break;
      case FRAME_DATA:
      case FRAME_CLOSE:
        EnterCriticalSection(&s->lock);
        if (f->closed) s->closing = true;
        else good = s->closing || bytes_add(&s->waiting, data, size, QUEUE);
        WakeConditionVariable(&s->changed);
        LeaveCriticalSection(&s->lock);
        break;
      default: good = false;
    }
  }
  return false;
}

static DWORD WINAPI hear(void *given) {
  struct stream *s = given;
  struct frames state;
  unsigned char block[8192];
  DWORD got;
  memset(&state, 0, sizeof state);
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), block, sizeof block, &got, NULL) && got > 0)
    if (!take(s, &state, block, got)) {
      end_now(s);
      return 0;
    }
  lose(s);
  return 0;
}

static bool touched(struct stream *s, FILETIME *last) {
  WIN32_FILE_ATTRIBUTE_DATA now;
  if (!GetFileAttributesExW(s->stamp, GetFileExInfoStandard, &now)) {
    /* The desktop takes the file away to end the terminal at once. */
    lose(s);
    return false;
  }
  if (CompareFileTime(&now.ftLastWriteTime, last) == 0) return false;
  *last = now.ftLastWriteTime;
  return true;
}

_Noreturn static DWORD WINAPI count_down(void *given) {
  struct stream *s = given;
  FILETIME last = {0, 0};
  int64_t asked = 0;
  for (;; Sleep(500)) {
    int64_t now = now_ms();
    if (s->stamp != NULL && touched(s, &last)) (void)InterlockedExchange64(&s->heard, now);
    if (now - s->heard >= SILENCE_MS) lose(s);
    if (asked == 0 && s->lost) {
      child_ask(s->child.pid, s->stamp != NULL);
      asked = now;
    }
    if (asked != 0 && now - asked >= GRACE_MS) end_now(s);
  }
}

/* The console belongs to the connection. When it closes, the program goes first. */
static struct stream *of_console;
static BOOL WINAPI on_console(DWORD event) {
  if (event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT) return TRUE;
  if (of_console != NULL) end_now(of_console);
  return TRUE;
}

static const struct request *request_of;
/* Before the program can say a word, so that the first line is always this one. */
static bool name_it(const struct child *c) {
  const struct request *r = request_of;
  char line[80];
  int len = snprintf(line, sizeof line, "%lu %lld\n", c->pid, (long long)c->created);
  DWORD put = 0;
  bool console;
  if (!want_flag(r, "console", &console)) return false;
  if (!console && marked() && (!mark_output() || !mark_say(NULL))) return false;
  if (!console)
    return WriteFile(GetStdHandle(STD_ERROR_HANDLE), line, (DWORD)len, &put, NULL) && put == (DWORD)len;
  wchar_t *path = file_of(r, L".pid");
  bool good = path != NULL && put_file(path, line);
  free(path);
  return good;
}

/*
 * The server hands a request to the shell of the user, and PowerShell as that shell turns every code
 * but 0 into 1. So the code is said as well: in the last line of a stream, in a file of a terminal.
 */
static void say_end(const struct request *r, bool console, DWORD code) {
  char words[32];
  if (!console) {
    (void)snprintf(words, sizeof words, "end %lu", code);
    if (marked()) (void)mark_say(words);
    return;
  }
  (void)snprintf(words, sizeof words, "%lu\n", code);
  wchar_t *path = file_of(r, L".status");
  if (path != NULL) (void)put_file(path, words);
  free(path);
}

int run_streaming(const struct request *r) {
  static struct stream s;
  struct wanted w;
  HANDLE theirs = NULL;
  wchar_t name[160];
  bool console;
  DWORD code = ENDED_BY_US;
  memset(&s, 0, sizeof s);
  InitializeCriticalSection(&s.lock);
  InitializeConditionVariable(&s.changed);
  s.heard = now_ms();
  if (!want_flag(r, "console", &console)) return refuse("request", 0);
  if (!wanted_read(r, &w)) return refuse_last();
  request_of = r;
  wchar_t *job = want_text(r, "job");
  bool named = job != NULL && job_name(job, name);
  bool wrong = job != NULL && !named;
  free(job);
  struct start start = {&w.command, w.folder, GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE),
                        GetStdHandle(STD_ERROR_HANDLE), NULL, named ? name : NULL, true, console, name_it};
  bool good = console ? (s.stamp = file_of(r, L".hb")) != NULL : CreatePipe(&theirs, &s.input, NULL, 0);
  if (!console) start.in = theirs;
  if (wrong) SetLastError(ERROR_BAD_ARGUMENTS);
  good = good && !wrong && child_start(&start, &s.child);
  if (!good) code = GetLastError();
  if (theirs != NULL) (void)CloseHandle(theirs);
  wanted_free(&w);
  if (!good) {
    SetLastError(code);
    return refuse_last();
  }
  of_console = &s;
  if (console) (void)SetConsoleCtrlHandler(on_console, TRUE);
  good = CreateThread(NULL, 0, count_down, &s, 0, NULL) != NULL &&
         (console || (CreateThread(NULL, 0, feed, &s, 0, NULL) != NULL &&
                      CreateThread(NULL, 0, hear, &s, 0, NULL) != NULL));
  if (!good) end_now(&s);
  (void)WaitForSingleObject(s.child.process, INFINITE);
  if (!GetExitCodeProcess(s.child.process, &code) || s.ended) code = ENDED_BY_US;
  /* What the program left behind ends with it. The other threads end with this process. */
  child_end(&s.child, ENDED_BY_US);
  say_end(r, console, code);
  return (int)code;
}
