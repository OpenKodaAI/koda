#include "run.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../common/platform.h"

enum { KEPT = 8 * 1024 * 1024, LAST_WORDS_MS = 1000 };

bool wanted_read(const struct request *r, struct wanted *w) {
  struct texts argv;
  struct texts keep;
  struct texts set;
  memset(w, 0, sizeof *w);
  bool good = want_texts(r, "argv", &argv);
  good = want_texts(r, "keep", &keep) && good;
  good = want_texts(r, "env", &set) && good;
  w->folder = want_text(r, "cwd");
  SetLastError(ERROR_BAD_ARGUMENTS);
  good = good && w->folder != NULL && command_make(&w->command, &argv, &keep, &set);
  DWORD code = GetLastError();
  texts_free(&argv);
  texts_free(&keep);
  texts_free(&set);
  if (!good) wanted_free(w);
  SetLastError(code);
  return good;
}

void wanted_free(struct wanted *w) {
  command_free(&w->command);
  free(w->folder);
  w->folder = NULL;
}

wchar_t *file_of(const struct request *r, const wchar_t *ending) {
  wchar_t *dir = want_text(r, "dir");
  wchar_t *id = want_text(r, "id");
  wchar_t *path = NULL;
  if (dir != NULL && id != NULL && plain_name(id)) {
    size_t len = wcslen(dir) + wcslen(id) + wcslen(ending) + 2;
    path = malloc(len * sizeof *path);
    if (path != NULL) (void)swprintf(path, len, L"%ls\\%ls%ls", dir, id, ending);
  }
  free(dir);
  free(id);
  if (path == NULL) SetLastError(ERROR_BAD_ARGUMENTS);
  return path;
}

bool put_file(const wchar_t *path, const char *text) {
  wchar_t name[4200];
  DWORD put = 0;
  DWORD len = (DWORD)strlen(text);
  if (swprintf(name, 4200, L"%ls.tmp", path) < 0) return false;
  HANDLE file = CreateFileW(name, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (file == INVALID_HANDLE_VALUE) return false;
  bool good = WriteFile(file, text, len, &put, NULL) && put == len && FlushFileBuffers(file);
  (void)CloseHandle(file);
  return good && MoveFileExW(name, path, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

struct copy {
  HANDLE from;
  HANDLE to;
  /** The disk had no room for something that belongs in the file. */
  bool full;
};

/* What passes the limit is read and dropped, so the program never waits for its reader. */
static DWORD WINAPI collect(void *given) {
  struct copy *c = given;
  char part[16384];
  DWORD got;
  DWORD put;
  size_t kept = 0;
  while (ReadFile(c->from, part, sizeof part, &got, NULL) && got > 0) {
    DWORD now = kept + got > KEPT ? (DWORD)(KEPT - kept) : got;
    if (now == 0 || c->full) continue;
    if (WriteFile(c->to, part, now, &put, NULL)) kept += put;
    else c->full = true;
  }
  return 0;
}

static HANDLE open_input(const struct request *r) {
  wchar_t *path = file_of(r, L".in");
  HANDLE file = path == NULL ? INVALID_HANDLE_VALUE
                             : CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL,
                                           OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (path != NULL && file == INVALID_HANDLE_VALUE && GetLastError() == ERROR_FILE_NOT_FOUND)
    file = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
  free(path);
  return file;
}

static HANDLE new_file(const struct request *r, const wchar_t *ending) {
  wchar_t *path = file_of(r, ending);
  HANDLE file = path == NULL ? INVALID_HANDLE_VALUE
                             : CreateFileW(path, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL,
                                           CREATE_NEW, 0, NULL);
  free(path);
  return file;
}

static void shut(HANDLE *h) {
  if (*h != NULL && *h != INVALID_HANDLE_VALUE) (void)CloseHandle(*h);
  *h = NULL;
}

int run_durable(const struct request *r, bool (*started)(const char *line)) {
  struct wanted w;
  struct child c;
  wchar_t name[160];
  char line[80];
  HANDLE threads[2] = {NULL, NULL};
  HANDLE ends[2] = {NULL, NULL};
  struct copy copies[2];
  memset(copies, 0, sizeof copies);
  if (!wanted_read(r, &w)) return refuse_last();
  wchar_t *job = want_text(r, "job");
  wchar_t *pid_file = file_of(r, L".pid");
  wchar_t *status_file = file_of(r, L".status");
  HANDLE in = open_input(r);
  bool good = job != NULL && job_name(job, name) && pid_file != NULL && status_file != NULL &&
              in != INVALID_HANDLE_VALUE;
  for (int i = 0; good && i < 2; i++) {
    copies[i].to = new_file(r, i == 0 ? L".out" : L".err");
    good = copies[i].to != INVALID_HANDLE_VALUE && CreatePipe(&copies[i].from, &ends[i], NULL, 0);
  }
  struct start s = {&w.command, w.folder, in, ends[0], ends[1], NULL, name, false, false, NULL};
  good = good && child_start(&s, &c);
  DWORD code = GetLastError();
  shut(&in);
  for (int i = 0; i < 2; i++) shut(&ends[i]);
  wanted_free(&w);
  free(job);
  int answered = 0;
  if (good) {
    (void)snprintf(line, sizeof line, "%lu %lld\n", c.pid, (long long)c.created);
    good = put_file(pid_file, line);
    code = GetLastError();
    if (!good) child_end(&c, 1);
  }
  if (good) {
    /* From here on the command runs, whether or not somebody still hears it. */
    (void)started(line);
    for (int i = 0; i < 2; i++) threads[i] = CreateThread(NULL, 0, collect, &copies[i], 0, NULL);
    DWORD result = 1;
    (void)WaitForSingleObject(c.process, INFINITE);
    (void)GetExitCodeProcess(c.process, &result);
    (void)WaitForMultipleObjects(2, threads, TRUE, LAST_WORDS_MS);
    (void)snprintf(line, sizeof line, copies[0].full || copies[1].full ? "%lu full\n" : "%lu\n", result);
    (void)put_file(status_file, line);
    /* What the command left behind still writes, and `kill` still finds its job by name. */
    (void)WaitForMultipleObjects(2, threads, TRUE, INFINITE);
    child_forget(&c);
  } else {
    SetLastError(code);
    answered = refuse_last();
  }
  for (int i = 0; i < 2; i++) {
    shut(&threads[i]);
    shut(&copies[i].from);
    shut(&copies[i].to);
  }
  free(pid_file);
  free(status_file);
  return answered;
}
