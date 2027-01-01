#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../common/platform.h"
#include "run.h"

/* What later connections ask about a durable command: its output, its end, and to end it. */
enum { FROM_MAX = 8 * 1024 * 1024, LOST_MS = 5000, KILLED = 137 };

/* Copies what is new. False when the reader is gone. */
static bool copy_new(HANDLE file, DWORD stream, bool *any) {
  char part[32768];
  DWORD got;
  DWORD put;
  while (file != INVALID_HANDLE_VALUE && ReadFile(file, part, sizeof part, &got, NULL) && got > 0) {
    *any = true;
    for (DWORD at = 0; at < got; at += put)
      if (!WriteFile(GetStdHandle(stream), part + at, got - at, &put, NULL) || put == 0) return false;
  }
  return true;
}

static HANDLE open_shared(const struct request *r, const wchar_t *ending) {
  wchar_t *path = file_of(r, ending);
  DWORD share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
  HANDLE file = path == NULL ? INVALID_HANDLE_VALUE
                             : CreateFileW(path, GENERIC_READ, share, NULL, OPEN_EXISTING,
                                           FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  free(path);
  return file;
}

static HANDLE open_process(int64_t pid, int64_t created, DWORD more) {
  int64_t real;
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE | more, FALSE, (DWORD)pid);
  if (process == NULL) return NULL;
  if (WaitForSingleObject(process, 0) == WAIT_TIMEOUT && process_created(process, &real) &&
      (created == 0 || real == created))
    return process;
  (void)CloseHandle(process);
  return NULL;
}

/* What a small file of the folder says, without its line feed. False when it is not there. */
static bool read_words(const wchar_t *path, char *into, DWORD room) {
  HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                            OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  DWORD got = 0;
  if (file == INVALID_HANDLE_VALUE) return false;
  bool good = ReadFile(file, into, room - 1, &got, NULL) != 0;
  (void)CloseHandle(file);
  into[good ? got : 0] = 0;
  into[strcspn(into, "\r\n")] = 0;
  return good && into[0] != 0;
}

/* The desktop closes the channel when it stops listening. The command goes on. */
static DWORD WINAPI until_input_ends(void *given) {
  char rest[256];
  DWORD got;
  (void)given;
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), rest, sizeof rest, &got, NULL) && got > 0) {
  }
  ExitProcess(0);
}

/* Where the program of the command is, or NULL when it has ended or is not known. */
static HANDLE program_of(const struct request *r, char *identity, DWORD room) {
  long long pid = 0;
  long long created = 0;
  wchar_t *path = file_of(r, L".pid");
  bool good = path != NULL && read_words(path, identity, room) && sscanf(identity, "%lld %lld", &pid, &created) == 2;
  free(path);
  if (!good) identity[0] = 0;
  return good && created > 0 ? open_process(pid, created, 0) : NULL;
}

int run_follow(const struct request *r) {
  static const wchar_t *const endings[2] = {L".out", L".err"};
  static const char *const names[2] = {"out", "err"};
  static const DWORD streams[2] = {STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
  HANDLE files[2];
  char words[80];
  char end[96];
  wchar_t *status = file_of(r, L".status");
  bool good = status != NULL;
  for (int i = 0; good && i < 2; i++) {
    LARGE_INTEGER from = {.QuadPart = 0};
    int64_t given = 0;
    struct span member;
    /* A missing number starts at the beginning. */
    if (json_member(r->root, names[i], &member) != JSON_ABSENT && !want_number(r, names[i], 0, FROM_MAX, &given))
      return refuse("request", 0);
    from.QuadPart = given;
    files[i] = open_shared(r, endings[i]);
    good = files[i] != INVALID_HANDLE_VALUE && SetFilePointerEx(files[i], from, NULL, FILE_BEGIN);
  }
  if (!good) return status == NULL ? refuse("request", 0) : refuse_last();
  HANDLE program = program_of(r, words, sizeof words);
  if (marked()) {
    if (words[0] == 0) return refuse("lost", 0);
    if (!mark_output() || !mark_say(words) || CreateThread(NULL, 0, until_input_ends, NULL, 0, NULL) == NULL) return 1;
  }
  (void)strcpy(words, "lost");
  int64_t gone = 0;
  bool last = false;
  for (;;) {
    bool any = false;
    for (int i = 0; good && i < 2; i++) good = copy_new(files[i], streams[i], &any);
    if (!good || last) break;
    /* The status comes after the last output, so one more look after it finds everything. */
    last = read_words(status, words, sizeof words);
    /* Who writes it can have been killed. It gets some time for the last words of the command. */
    if (!last && (program == NULL || WaitForSingleObject(program, 0) == WAIT_OBJECT_0)) {
      if (gone == 0) gone = now_ms();
      last = now_ms() - gone >= LOST_MS;
    }
    if (!any && !last) Sleep(50);
  }
  for (int i = 0; i < 2; i++) (void)CloseHandle(files[i]);
  if (program != NULL) (void)CloseHandle(program);
  free(status);
  if (!good) return 1;
  (void)snprintf(end, sizeof end, "end %s", words);
  if (marked()) return mark_say(end) ? 0 : 1;
  return strcmp(words, "lost") == 0 ? refuse("lost", 0) : 0;
}

/* The job of `jobs` that holds this process, or NULL. */
static HANDLE job_with(const struct texts *jobs, HANDLE process) {
  wchar_t name[160];
  for (size_t i = 0; i < jobs->count; i++) {
    BOOL inside = FALSE;
    HANDLE job = job_name(jobs->at[i], name) ? OpenJobObjectW(JOB_OBJECT_TERMINATE | JOB_OBJECT_QUERY, FALSE, name) : NULL;
    /* The name of a job can belong to somebody else. Ours holds the process that was recorded. */
    if (job != NULL && (process == NULL || (IsProcessInJob(process, job, &inside) && inside))) return job;
    if (job != NULL) (void)CloseHandle(job);
  }
  return NULL;
}

int run_kill(const struct request *r) {
  int64_t pid;
  int64_t created;
  int64_t grace = 5000;
  struct texts jobs;
  struct span member;
  struct bytes out = {0};
  wchar_t *one = want_text(r, "job");
  struct texts single = {&one, 1};
  bool good = want_texts(r, "jobs", &jobs) && want_number(r, "pid", 4, 0xffffffffLL, &pid) &&
              want_number(r, "created", 1, INT64_MAX, &created) && (one != NULL || jobs.count > 0) &&
              (json_member(r->root, "grace", &member) == JSON_ABSENT || want_number(r, "grace", 0, 600000, &grace));
  HANDLE process = good ? open_process(pid, created, PROCESS_QUERY_INFORMATION) : NULL;
  /* The leader can be gone while what it started runs on. `job` names the one that was its own. */
  HANDLE job = !good ? NULL : one != NULL ? job_with(&single, process) : process == NULL ? NULL : job_with(&jobs, process);
  free(one);
  texts_free(&jobs);
  if (!good) return refuse("request", 0);
  if (job != NULL && process != NULL && grace > 0) {
    child_ask((DWORD)pid, false);
    (void)WaitForSingleObject(process, (DWORD)grace);
  }
  bool ended = job != NULL && TerminateJobObject(job, KILLED);
  if (process != NULL) (void)CloseHandle(process);
  if (job != NULL) (void)CloseHandle(job);
  say(&out, ended ? "{\"killed\":true}" : "{\"killed\":false}");
  return answer(&out);
}

int run_proc(const struct request *r) {
  int64_t pid;
  int64_t created;
  struct bytes out = {0};
  if (!want_number(r, "pid", 4, 0xffffffffLL, &pid)) return refuse("request", 0);
  HANDLE process = open_process(pid, 0, 0);
  if (process == NULL || !process_created(process, &created)) {
    say(&out, "{\"pid\":null,\"created\":null}");
    return answer(&out);
  }
  (void)CloseHandle(process);
  say(&out, "{\"pid\":");
  say_number(&out, pid);
  say(&out, ",\"created\":");
  say_number(&out, created);
  say(&out, "}");
  return answer(&out);
}
