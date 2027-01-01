#include "own.h"

#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>

#include "child.h"

enum { NOT_STARTED = 127, ENDED_WITH_OWNER = 125, LISTED = 64 };

static const wchar_t *past_blanks(const wchar_t *at) { return at + wcsspn(at, L" \t"); }

/* The name of a program has no escapes: it ends at the second quote or at the first blank. */
static const wchar_t *past_program(const wchar_t *at) {
  if (*at != L'"') return at + wcscspn(at, L" \t");
  at += 1 + wcscspn(at + 1, L"\"");
  return *at == L'"' ? at + 1 : at;
}

/* The owner is named by its number, and one that is younger than this process only took it over. */
static HANDLE open_owner(DWORD pid) {
  int64_t theirs;
  int64_t ours;
  HANDLE owner = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_DUP_HANDLE, FALSE, pid);
  if (owner == NULL) return NULL;
  if (process_created(owner, &theirs) && process_created(GetCurrentProcess(), &ours) && theirs <= ours)
    return owner;
  (void)CloseHandle(owner);
  SetLastError(ERROR_NOT_FOUND);
  return NULL;
}

/* The job of a program that left others behind stays open in the owner. */
static void hand_over(const struct child *c, HANDLE owner) {
  struct {
    JOBOBJECT_BASIC_PROCESS_ID_LIST head;
    ULONG_PTR more[LISTED];
  } list;
  HANDLE kept;
  bool some = !QueryInformationJobObject(c->job, JobObjectBasicProcessIdList, &list, sizeof list, NULL);
  /* A list that is too long is an answer too. */
  for (DWORD i = 0; !some && i < list.head.NumberOfProcessIdsInList; i++)
    some = list.head.ProcessIdList[i] != c->pid;
  if (some) (void)DuplicateHandle(GetCurrentProcess(), c->job, owner, &kept, 0, FALSE, DUPLICATE_SAME_ACCESS);
}

int own(void) {
  static const DWORD names[3] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
  /* The line goes on as it came, so every rule of quoting stays the one of the caller. */
  const wchar_t *at = past_blanks(past_program(GetCommandLineW()));
  at = past_blanks(at + wcscspn(at, L" \t"));
  wchar_t *end;
  DWORD pid = wcstoul(at, &end, 10);
  wchar_t *line = _wcsdup(past_blanks(end));
  const wchar_t *stop = line == NULL ? NULL : past_program(line);
  wchar_t *program = stop == NULL || stop == line ? NULL : _wcsdup(line);
  if (pid == 0 || program == NULL) {
    (void)fprintf(stderr, "usage: koda-winsup own <pid> <program> [arguments]\n");
    return 2;
  }
  program[stop - line] = 0;
  if (*program == L'"') {
    size_t len = wcslen(program);
    if (len > 1) program[len - 1] = 0;
    (void)wmemmove(program, program + 1, len);
  }
  struct command command = {program, line, NULL};
  struct start start = {&command, NULL, GetStdHandle(names[0]), GetStdHandle(names[1]), GetStdHandle(names[2]),
                        NULL,     NULL, true,                   true,                   NULL};
  struct child child;
  DWORD code = NOT_STARTED;
  HANDLE owner = open_owner(pid);
  if (owner == NULL || !child_start(&start, &child)) {
    (void)fprintf(stderr, "koda-winsup: the program did not start (%lu)\n", GetLastError());
    return NOT_STARTED;
  }
  /* A pipe that this process kept open would never end for the owner. */
  for (int i = 0; i < 3; i++) (void)CloseHandle(GetStdHandle(names[i]));
  HANDLE both[2] = {child.process, owner};
  if (WaitForMultipleObjects(2, both, FALSE, INFINITE) != WAIT_OBJECT_0) {
    child_end(&child, ENDED_WITH_OWNER);
    return ENDED_WITH_OWNER;
  }
  (void)GetExitCodeProcess(child.process, &code);
  hand_over(&child, owner);
  return (int)code;
}
