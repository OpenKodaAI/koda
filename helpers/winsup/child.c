#include "child.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

bool process_created(HANDLE process, int64_t *at) {
  FILETIME created;
  FILETIME ignored[3];
  if (!GetProcessTimes(process, &created, &ignored[0], &ignored[1], &ignored[2])) return false;
  int64_t ticks = (int64_t)((uint64_t)created.dwHighDateTime << 32 | created.dwLowDateTime);
  /* Ticks of 100 ns since 1601 pass what JavaScript holds exactly. */
  *at = (ticks - 116444736000000000LL) / 10;
  return true;
}

bool job_name(const wchar_t *name, wchar_t out[160]) {
  return plain_name(name) && swprintf(out, 160, L"Global\\koda-%ls", name) > 0;
}

static HANDLE new_job(const struct start *s) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit;
  memset(&limit, 0, sizeof limit);
  HANDLE job = CreateJobObjectW(NULL, s->job);
  if (job == NULL) return NULL;
  bool taken = s->job != NULL && GetLastError() == ERROR_ALREADY_EXISTS;
  if (s->with_us) limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  /* No box on a desktop that nobody sees: a program that fails has to end. */
  limit.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  if (!taken && SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limit, sizeof limit))
    return job;
  DWORD code = taken ? ERROR_ALREADY_EXISTS : GetLastError();
  (void)CloseHandle(job);
  SetLastError(code);
  return NULL;
}

/* Only the three streams are inherited, whatever else this process has open. */
static bool only_streams(STARTUPINFOEXW *info, const struct start *s, HANDLE *list) {
  SIZE_T size = 0;
  DWORD count = 0;
  HANDLE given[3] = {s->in, s->out, s->err};
  for (int i = 0; i < 3; i++) {
    if (!SetHandleInformation(given[i], HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) return false;
    /* The same handle twice in the list is an error. */
    bool seen = false;
    for (DWORD k = 0; k < count; k++) seen = seen || list[k] == given[i];
    if (!seen) list[count++] = given[i];
  }
  (void)InitializeProcThreadAttributeList(NULL, 1, 0, &size);
  info->lpAttributeList = malloc(size);
  if (info->lpAttributeList == NULL) return false;
  if (!InitializeProcThreadAttributeList(info->lpAttributeList, 1, 0, &size)) {
    free(info->lpAttributeList);
    info->lpAttributeList = NULL;
    return false;
  }
  return UpdateProcThreadAttribute(info->lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, list,
                                   count * sizeof *list, NULL, NULL);
}

bool child_start(const struct start *s, struct child *c) {
  STARTUPINFOEXW info;
  PROCESS_INFORMATION made;
  HANDLE list[3];
  DWORD flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT;
  memset(&info, 0, sizeof info);
  memset(c, 0, sizeof *c);
  info.StartupInfo.cb = sizeof info;
  if (s->console != NULL) {
    /* The program would take the streams of this process and not those of its console. */
    for (int i = 0; i < 3; i++) (void)SetStdHandle((DWORD)(-10 - i), NULL);
    info.lpAttributeList = s->console;
  } else {
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.hStdInput = s->in;
    info.StartupInfo.hStdOutput = s->out;
    info.StartupInfo.hStdError = s->err;
    flags |= CREATE_NEW_PROCESS_GROUP | (s->shares_console ? 0 : CREATE_NO_WINDOW);
  }
  c->job = new_job(s);
  bool good = c->job != NULL && (s->console != NULL || only_streams(&info, s, list)) &&
              CreateProcessW(s->command->program, s->command->line, NULL, NULL, s->console == NULL,
                             flags, s->command->block, s->folder, &info.StartupInfo, &made);
  DWORD code = GetLastError();
  if (s->console == NULL && info.lpAttributeList != NULL) {
    DeleteProcThreadAttributeList(info.lpAttributeList);
    free(info.lpAttributeList);
  }
  if (good) {
    c->process = made.hProcess;
    c->pid = made.dwProcessId;
    good = AssignProcessToJobObject(c->job, made.hProcess) && process_created(made.hProcess, &c->created) &&
           (s->ready == NULL || s->ready(c)) && ResumeThread(made.hThread) != (DWORD)-1;
    code = GetLastError();
    if (!good) (void)TerminateProcess(made.hProcess, 1);
    (void)CloseHandle(made.hThread);
  }
  if (!good) child_forget(c);
  SetLastError(code);
  return good;
}

/* The signal is for the program and its group. This process does not end with it. */
static BOOL WINAPI not_for_us(DWORD kind) { return kind == CTRL_BREAK_EVENT || kind == CTRL_C_EVENT; }

void child_ask(DWORD pid, bool shares_console) {
  static const DWORD names[3] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
  if (shares_console) {
    (void)GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid);
    return;
  }
  /* The signal goes through a console, so this process joins that of the program first. */
  HANDLE ours[3];
  for (int i = 0; i < 3; i++) ours[i] = GetStdHandle(names[i]);
  (void)FreeConsole();
  if (AttachConsole(pid)) {
    (void)SetConsoleCtrlHandler(not_for_us, TRUE);
    (void)GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid);
    (void)FreeConsole();
  }
  /* A change of the console can take the standard streams with it. */
  for (int i = 0; i < 3; i++) (void)SetStdHandle(names[i], ours[i]);
}

void child_end(struct child *c, UINT code) { (void)TerminateJobObject(c->job, code); }

void child_forget(struct child *c) {
  if (c->process != NULL) (void)CloseHandle(c->process);
  if (c->job != NULL) (void)CloseHandle(c->job);
  memset(c, 0, sizeof *c);
}
