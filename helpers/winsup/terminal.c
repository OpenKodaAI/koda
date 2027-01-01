#include "terminal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../common/frames.h"
#include "../common/platform.h"
#include "pipe.h"
#include "run.h"

enum { RING = 1024 * 1024, READER_MS = 5000, LAST_WORDS_MS = 1000, SIZE_LINE = 13 };

typedef HRESULT(WINAPI *create_console)(COORD, HANDLE, HANDLE, DWORD, HPCON *);
typedef HRESULT(WINAPI *resize_console)(HPCON, COORD);
typedef void(WINAPI *close_console)(HPCON);

static struct {
  create_console create;
  resize_console resize;
  close_console close;
} api;

/* The functions are looked up, so the program starts on a system that lacks them. */
bool terminal_possible(void) {
  HMODULE kernel = GetModuleHandleW(L"kernel32.dll");
  if (kernel == NULL) return false;
  FARPROC create = GetProcAddress(kernel, "CreatePseudoConsole");
  FARPROC resize = GetProcAddress(kernel, "ResizePseudoConsole");
  FARPROC close = GetProcAddress(kernel, "ClosePseudoConsole");
  memcpy(&api.create, &create, sizeof create);
  memcpy(&api.resize, &resize, sizeof resize);
  memcpy(&api.close, &close, sizeof close);
  return create != NULL && resize != NULL && close != NULL;
}

struct screen {
  struct child child;
  HPCON console;
  HANDLE keys;
  HANDLE shown;
  wchar_t pipe[160];
  CRITICAL_SECTION lock;
  unsigned char *ring;
  /** All bytes so far. The ring holds the last of them. */
  uint64_t written;
  HANDLE reader;
};

static void let_go(struct screen *s) {
  if (s->reader == INVALID_HANDLE_VALUE) return;
  /* Not `DisconnectNamedPipe` alone: bytes that wait in the pipe would be lost with it. */
  (void)CancelIoEx(s->reader, NULL);
  (void)DisconnectNamedPipe(s->reader);
  s->reader = INVALID_HANDLE_VALUE;
}

static DWORD WINAPI show(void *given) {
  struct screen *s = given;
  unsigned char part[16384];
  DWORD got;
  while (ReadFile(s->shown, part, sizeof part, &got, NULL) && got > 0) {
    EnterCriticalSection(&s->lock);
    for (DWORD i = 0; i < got; i++) s->ring[s->written++ % RING] = part[i];
    /* A reader that does not read is let go, so it cannot stop the program. */
    if (s->reader != INVALID_HANDLE_VALUE && !pipe_write(s->reader, part, got, READER_MS)) let_go(s);
    LeaveCriticalSection(&s->lock);
  }
  return 0;
}

static bool replay(const struct screen *s, HANDLE to) {
  size_t from = s->written > RING ? (size_t)(s->written % RING) : 0;
  size_t len = s->written > RING ? RING : (size_t)s->written;
  size_t first = len < RING - from ? len : RING - from;
  return pipe_write(to, s->ring + from, first, READER_MS) && pipe_write(to, s->ring, len - first, READER_MS);
}

/* `S#####,#####\n`: columns and rows. */
static bool resize(struct screen *s, const unsigned char *line) {
  long number[2] = {0, 0};
  for (int i = 1; i < SIZE_LINE - 1; i++) {
    if (i == 6 ? line[i] != ',' : line[i] < '0' || line[i] > '9') return false;
    if (i != 6) number[i > 6] = number[i > 6] * 10 + (line[i] - '0');
  }
  if (line[SIZE_LINE - 1] != '\n' || number[0] < 1 || number[1] < 1 || number[0] > 1000 || number[1] > 1000)
    return false;
  /* A console that keeps its size is no reason to lose the connection. */
  (void)api.resize(s->console, (COORD){(SHORT)number[0], (SHORT)number[1]});
  return true;
}

struct typed {
  struct frames frames;
  unsigned char size[SIZE_LINE];
  size_t have;
};

/* Splits the lines for the size from the frames that the other helpers know. */
static bool type(struct screen *s, struct typed *t, const unsigned char *at, size_t len) {
  unsigned char data[FRAME_DATA_MAX];
  size_t size;
  DWORD put;
  while (len > 0) {
    if (t->have > 0 || (t->frames.have == 0 && *at == 'S')) {
      t->size[t->have++] = *at++;
      len--;
      if (t->have == SIZE_LINE) {
        t->have = 0;
        if (!resize(s, t->size)) return false;
      }
      continue;
    }
    /* One line at a time, so that the start of the next one can be a size. */
    const unsigned char *end = memchr(at, '\n', len);
    size_t now = end == NULL ? len : (size_t)(end - at) + 1;
    const unsigned char *piece = at;
    size_t left = now;
    at += now;
    len -= now;
    enum frame kind = frames_next(&t->frames, &piece, &left, data, &size);
    if (kind == FRAME_MORE || kind == FRAME_HEART) continue;
    if (kind != FRAME_DATA) return false;
    bool good = WriteFile(s->keys, data, (DWORD)size, &put, NULL) && put == size;
    wipe(data, sizeof data);
    if (!good) return false;
  }
  return true;
}

struct visit {
  struct screen *screen;
  HANDLE pipe;
};

static DWORD WINAPI serve(void *given) {
  struct visit *v = given;
  struct screen *s = v->screen;
  struct typed t;
  unsigned char block[8192];
  long got;
  memset(&t, 0, sizeof t);
  while ((got = pipe_read(v->pipe, block, sizeof block, INFINITE)) > 0 && type(s, &t, block, (size_t)got)) {
  }
  wipe(block, sizeof block);
  EnterCriticalSection(&s->lock);
  if (s->reader == v->pipe) let_go(s);
  LeaveCriticalSection(&s->lock);
  (void)CloseHandle(v->pipe);
  free(v);
  return 0;
}

_Noreturn static DWORD WINAPI receive(void *given) {
  struct screen *s = given;
  bool first = false;
  for (;;) {
    HANDLE pipe = pipe_serve(s->pipe, first);
    if (pipe == INVALID_HANDLE_VALUE || !pipe_accept(pipe, INFINITE)) {
      if (pipe != INVALID_HANDLE_VALUE) (void)CloseHandle(pipe);
      Sleep(200);
      continue;
    }
    struct visit *v = malloc(sizeof *v);
    EnterCriticalSection(&s->lock);
    let_go(s);
    bool good = v != NULL && replay(s, pipe);
    if (good) {
      *v = (struct visit){s, pipe};
      s->reader = pipe;
      HANDLE thread = CreateThread(NULL, 0, serve, v, 0, NULL);
      good = thread != NULL;
      if (good) (void)CloseHandle(thread);
      else s->reader = INVALID_HANDLE_VALUE;
    }
    LeaveCriticalSection(&s->lock);
    if (!good) {
      free(v);
      (void)CloseHandle(pipe);
    }
  }
}

static LPPROC_THREAD_ATTRIBUTE_LIST list_with(HPCON console) {
  SIZE_T size = 0;
  (void)InitializeProcThreadAttributeList(NULL, 1, 0, &size);
  LPPROC_THREAD_ATTRIBUTE_LIST list = malloc(size);
  if (list != NULL && InitializeProcThreadAttributeList(list, 1, 0, &size) &&
      UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, console, sizeof console, NULL, NULL))
    return list;
  free(list);
  return NULL;
}

static bool open_console(struct screen *s, const struct request *r) {
  int64_t cols;
  int64_t rows;
  HANDLE theirs[2] = {NULL, NULL};
  if (!want_number(r, "cols", 1, 1000, &cols) || !want_number(r, "rows", 1, 1000, &rows)) {
    SetLastError(ERROR_BAD_ARGUMENTS);
    return false;
  }
  COORD size = {(SHORT)cols, (SHORT)rows};
  bool good = CreatePipe(&theirs[0], &s->keys, NULL, 0) && CreatePipe(&s->shown, &theirs[1], NULL, 0) &&
              SUCCEEDED(api.create(size, theirs[0], theirs[1], 0, &s->console));
  for (int i = 0; i < 2; i++)
    if (theirs[i] != NULL) (void)CloseHandle(theirs[i]);
  return good;
}

int terminal(const struct request *r, bool (*started)(const char *line)) {
  static struct screen s;
  struct wanted w;
  wchar_t job[160];
  char line[80];
  DWORD code = 1;
  memset(&s, 0, sizeof s);
  s.reader = INVALID_HANDLE_VALUE;
  InitializeCriticalSection(&s.lock);
  s.ring = malloc(RING);
  if (!terminal_possible()) return refuse("no_console", 0);
  if (s.ring == NULL || !wanted_read(r, &w)) return refuse_last();
  wchar_t *pipe = want_text(r, "pipe");
  wchar_t *name = want_text(r, "job");
  wchar_t *pid_file = file_of(r, L".pid");
  wchar_t *status_file = file_of(r, L".status");
  LPPROC_THREAD_ATTRIBUTE_LIST list = NULL;
  SetLastError(ERROR_BAD_ARGUMENTS);
  bool good = pipe != NULL && pipe_name(pipe, s.pipe) && name != NULL && job_name(name, job) && pid_file != NULL &&
              status_file != NULL && open_console(&s, r) && (list = list_with(s.console)) != NULL;
  struct start start = {&w.command, w.folder, NULL, NULL, NULL, list, job, false, false, NULL};
  good = good && child_start(&start, &s.child);
  code = GetLastError();
  wanted_free(&w);
  free(pipe);
  free(name);
  if (good) {
    (void)snprintf(line, sizeof line, "%lu %lld\n", s.child.pid, (long long)s.child.created);
    good = put_file(pid_file, line);
    code = GetLastError();
    if (!good) child_end(&s.child, 1);
  }
  if (!good) {
    SetLastError(code);
    return refuse_last();
  }
  HANDLE shown = CreateThread(NULL, 0, show, &s, 0, NULL);
  (void)CreateThread(NULL, 0, receive, &s, 0, NULL);
  (void)started(line);
  (void)WaitForSingleObject(s.child.process, INFINITE);
  (void)GetExitCodeProcess(s.child.process, &code);
  child_end(&s.child, code);
  /* Closing the console makes it write what is left. Then its pipe ends. */
  api.close(s.console);
  if (shown != NULL) (void)WaitForSingleObject(shown, LAST_WORDS_MS);
  (void)snprintf(line, sizeof line, "%lu\n", code);
  (void)put_file(status_file, line);
  EnterCriticalSection(&s.lock);
  if (s.reader != INVALID_HANDLE_VALUE) (void)FlushFileBuffers(s.reader);
  let_go(&s);
  return 0;
}

static DWORD WINAPI pass_keys(void *given) {
  HANDLE pipe = given;
  char block[8192];
  DWORD got;
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), block, sizeof block, &got, NULL) && got > 0)
    if (!pipe_write(pipe, block, got, INFINITE)) break;
  /* The connection has ended. The terminal stays. */
  ExitProcess(0);
}

int terminal_attach(const struct request *r) {
  wchar_t path[160];
  char block[16384];
  long got;
  wchar_t *name = want_text(r, "pipe");
  bool good = name != NULL && pipe_name(name, path);
  free(name);
  if (!good) return refuse("request", 0);
  HANDLE pipe = pipe_open(path, READER_MS);
  if (pipe == INVALID_HANDLE_VALUE) return refuse_last();
  if (CreateThread(NULL, 0, pass_keys, pipe, 0, NULL) == NULL) return refuse_last();
  while ((got = pipe_read(pipe, block, sizeof block, INFINITE)) > 0)
    if (!output_write(block, (size_t)got, now_ms() + 60000)) break;
  return 0;
}
