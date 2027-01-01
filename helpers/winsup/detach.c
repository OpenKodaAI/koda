#include "detach.h"

#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>
#include <string.h>

#include "../common/platform.h"
#include "../win32/text.h"
#include "pipe.h"
#include "run.h"
#include "terminal.h"

enum { STEP_MS = 20000, VARIABLES_LIMIT = 4 * 1024 * 1024 };

static HANDLE starter;

static bool random_name(char name[48]) {
  unsigned char raw[16];
  if (!random_bytes(raw, sizeof raw)) return false;
  (void)strcpy(name, "start-");
  for (size_t i = 0; i < sizeof raw; i++) (void)snprintf(name + 6 + 2 * i, 3, "%02x", raw[i]);
  return true;
}

/* All variables of this process as one JSON object with a list. `keep` picks from them later. */
static bool variables(struct bytes *out) {
  wchar_t *all = GetEnvironmentStringsW();
  bool first = true;
  if (all == NULL) return false;
  say(out, "{\"env\":[");
  for (const wchar_t *at = all; *at != 0; at += wcslen(at) + 1) {
    if (*at == L'=') continue;
    if (!first) say(out, ",");
    first = false;
    say_text(out, at);
  }
  say(out, "]}\n");
  (void)FreeEnvironmentStringsW(all);
  return true;
}

static bool break_away(wchar_t *line, DWORD *pid) {
  STARTUPINFOW info;
  PROCESS_INFORMATION made;
  memset(&info, 0, sizeof info);
  info.cb = sizeof info;
  if (!CreateProcessW(NULL, line, NULL, NULL, FALSE,
                      CREATE_BREAKAWAY_FROM_JOB | CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP, NULL, NULL,
                      &info, &made))
    return false;
  *pid = made.dwProcessId;
  (void)CloseHandle(made.hProcess);
  (void)CloseHandle(made.hThread);
  return true;
}

/* Reads one line that the other side ends with a line feed. */
static bool read_line(HANDLE pipe, struct bytes *line, size_t limit) {
  char byte;
  while (pipe_read(pipe, &byte, 1, STEP_MS) == 1) {
    if (byte == '\n') return bytes_add(line, "", 1, limit + 1);
    if (!bytes_add(line, &byte, 1, limit)) return false;
  }
  return false;
}

static bool hand_over(HANDLE pipe, DWORD pid, const struct request *r, struct bytes *said) {
  struct bytes more = {0};
  ULONG other = 0;
  /* The name of the pipe can be guessed by nobody, and still only the new process may read it. */
  bool good = pipe_accept(pipe, STEP_MS) && GetNamedPipeClientProcessId(pipe, &other) && other == pid &&
              variables(&more) && pipe_write(pipe, more.data, more.len, STEP_MS) &&
              pipe_write(pipe, r->line.data, r->line.len, STEP_MS) && pipe_write(pipe, "\n", 1, STEP_MS) &&
              read_line(pipe, said, 4096);
  bytes_free(&more);
  return good;
}

int detach(const char *what, const struct request *r) {
  char name[48];
  wchar_t path[160];
  wchar_t own[4200];
  wchar_t line[4400];
  DWORD pid = 0;
  long long child;
  long long created;
  struct bytes said = {0};
  struct bytes out = {0};
  if (strcmp(what, "run") != 0 && strcmp(what, "pty") != 0) return refuse("request", 0);
  wchar_t *wide = random_name(name) ? widen(name) : NULL;
  if (wide == NULL || !pipe_name(wide, path)) return refuse("system", 0);
  free(wide);
  DWORD len = GetModuleFileNameW(NULL, own, 4200);
  if (len == 0 || len >= 4200) return refuse_last();
  (void)swprintf(line, 4400, L"\"%ls\" detached %hs %hs", own, what, name);
  HANDLE pipe = pipe_serve(path, true);
  if (pipe == INVALID_HANDLE_VALUE) return refuse_last();
  const char *via = "wmi";
  bool good = wmi_start(line, &pid);
  if (!good) {
    via = "breakaway";
    good = break_away(line, &pid);
  }
  if (!good) {
    (void)CloseHandle(pipe);
    return refuse("not_detachable", GetLastError());
  }
  good = hand_over(pipe, pid, r, &said);
  (void)CloseHandle(pipe);
  if (!good) {
    bytes_free(&said);
    return refuse("not_detachable", 0);
  }
  if (sscanf((const char *)said.data, "%lld %lld", &child, &created) == 2) {
    bool follow;
    if (want_flag(r, "follow", &follow) && follow) {
      bytes_free(&said);
      return run_follow(r);
    }
    say(&out, "{\"pid\":");
    say_number(&out, child);
    say(&out, ",\"created\":");
    say_number(&out, created);
    say(&out, ",\"supervisor\":");
    say_number(&out, pid);
    say(&out, ",\"via\":\"");
    say(&out, via);
    say(&out, "\"}");
    bytes_free(&said);
    return answer(&out);
  }
  if (marked()) {
    /* `{"error":"<word>",…}`: the word is one of ours. */
    char word[32] = "system";
    (void)sscanf((const char *)said.data, "{\"error\":\"%31[a-z_]", word);
    bytes_free(&said);
    return refuse(word, 0);
  }
  /* What the other side refused is passed on as it is. */
  say(&out, (const char *)said.data);
  bytes_free(&said);
  (void)answer(&out);
  return 1;
}

bool detached_started(const char *line) {
  bool good = starter != INVALID_HANDLE_VALUE && pipe_write(starter, line, strlen(line), STEP_MS);
  if (starter != INVALID_HANDLE_VALUE) {
    (void)FlushFileBuffers(starter);
    (void)CloseHandle(starter);
  }
  starter = INVALID_HANDLE_VALUE;
  return good;
}

static bool take_variables(struct bytes *line) {
  struct request r = {{0}, {(const char *)line->data, line->len - 1}};
  struct texts all;
  bool good = json_valid(r.root) && want_texts(&r, "env", &all);
  for (size_t i = 0; good && i < all.count; i++) {
    wchar_t *equals = wcschr(all.at[i], L'=');
    if (equals == NULL) continue;
    *equals = 0;
    (void)SetEnvironmentVariableW(all.at[i], equals + 1);
    *equals = L'=';
  }
  if (good) texts_free(&all);
  return good;
}

int detached(const char *what, const char *name) {
  wchar_t path[160];
  struct bytes first = {0};
  struct request r;
  memset(&r, 0, sizeof r);
  wchar_t *wide = widen(name);
  bool good = wide != NULL && pipe_name(wide, path);
  free(wide);
  if (!good) return 2;
  starter = pipe_open(path, STEP_MS);
  if (starter == INVALID_HANDLE_VALUE) return 2;
  good = read_line(starter, &first, VARIABLES_LIMIT) && take_variables(&first) &&
         read_line(starter, &r.line, REQUEST_LIMIT);
  bytes_free(&first);
  if (!good) return 2;
  r.root = (struct span){(const char *)r.line.data, r.line.len - 1};
  if (!json_valid(r.root)) return 2;
  answer_through(detached_started);
  int code = strcmp(what, "pty") == 0 ? terminal(&r, detached_started) : run_durable(&r, detached_started);
  request_free(&r);
  return code;
}
