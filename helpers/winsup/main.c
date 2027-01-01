/*
 * koda-winsup: what a POSIX host does with `sh`, `setsid`, `tmux` and `lsof`, for a Windows host
 * (L24b §5.30, tier 1). The subcommand is the only argument. The request is one line of JSON on
 * the standard input. `own` is different: it takes the command of a child of the Core as it is.
 */
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>
#include <string.h>

#include "../common/platform.h"
#include "../common/selftest.h"
#include "detach.h"
#include "files.h"
#include "own.h"
#include "run.h"
#include "sockets.h"
#include "terminal.h"
#include "watch.h"

/* A program is started in a job, waited for and asked for its code. Then the common tests run. */
static int winsup_selftest(void) {
  wchar_t folder[MAX_PATH];
  wchar_t shell[MAX_PATH + 16];
  wchar_t *parts[] = {shell, L"/d", L"/c", L"exit", L"7"};
  struct texts argv = {parts, 5};
  struct texts none = {NULL, 0};
  struct command command;
  struct child child;
  DWORD code = 0;
  UINT len = GetSystemDirectoryW(folder, MAX_PATH);
  if (len == 0 || len >= MAX_PATH) return refuse_last();
  (void)swprintf(shell, MAX_PATH + 16, L"%ls\\cmd.exe", folder);
  if (!command_make(&command, &argv, &none, &none)) return refuse_last();
  HANDLE nul = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
                           OPEN_EXISTING, 0, NULL);
  struct start start = {&command, folder, nul, nul, nul, NULL, NULL, true, false, NULL};
  bool good = nul != INVALID_HANDLE_VALUE && child_start(&start, &child);
  command_free(&command);
  if (!good) return refuse_last();
  good = WaitForSingleObject(child.process, 30000) == WAIT_OBJECT_0 &&
         GetExitCodeProcess(child.process, &code) && code == 7;
  child_forget(&child);
  if (!good) return refuse("selftest", code);
  return selftest("koda-winsup", terminal_possible() ? ",\"pty\":true" : ",\"pty\":false");
}

static const struct {
  const char *name;
  int (*act)(const struct request *r);
} asked[] = {
    {"run --stream", run_streaming}, {"follow", run_follow}, {"kill", run_kill},
    {"proc", run_proc},              {"watch", watch},       {"attach", terminal_attach},
};

static bool never_told(const char *line) {
  (void)line;
  return true;
}

static int with_request(int count, char **args) {
  char name[32] = "";
  struct request r;
  int code = 2;
  bool known = true;
  if (count > 2 || strlen(args[0]) + (count == 2 ? strlen(args[1]) : 0) > 30) return 2;
  (void)snprintf(name, sizeof name, count == 2 ? "%s %s" : "%s", args[0], count == 2 ? args[1] : "");
  if (!request_take(&r) || !mark_read(&r)) return refuse("request", 0);
  if (strcmp(name, "run") == 0) code = run_durable(&r, never_told);
  else if (count == 2 && strcmp(args[0], "detach") == 0) code = detach(args[1], &r);
  else {
    /* A program may end with 2 as well, so the code does not say whether the word is one of ours. */
    known = false;
    for (size_t i = 0; !known && i < sizeof asked / sizeof *asked; i++)
      if (strcmp(name, asked[i].name) == 0) {
        known = true;
        code = asked[i].act(&r);
      }
  }
  if (!known) (void)fprintf(stderr, "koda-winsup: unknown command\n");
  request_free(&r);
  return code;
}

int helper(int count, char **args) {
  count--;
  args++;
  /* A crash writes no dump and opens no window. The programs that it starts take this over. */
  (void)SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  if (count == 3 && strcmp(args[0], "detached") == 0) return detached(args[1], args[2]);
  if (count == 1 && strcmp(args[0], "selftest") == 0) return winsup_selftest();
  if (count == 1 && strcmp(args[0], "ports") == 0) return sockets();
  if (count == 1 && strcmp(args[0], "fs") == 0) return files();
  if (count > 0 && strcmp(args[0], "own") == 0) return own();
  if (count > 0) return with_request(count, args);
  (void)fprintf(stderr, "usage: koda-winsup run|follow|kill|proc|detach|attach|fs|watch|ports|own|selftest\n");
  return 2;
}
