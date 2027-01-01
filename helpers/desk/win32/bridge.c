#include "view.h"

#include <sddl.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "../../win32/text.h"
#include "../../winsup/pipe.h"

/*
 * From session 0 into the session of the person. The name of the pipe is a word of this start that
 * nobody can guess, one connection is taken, and only the same user can open it. Another program of
 * that user is no part of Koda, so each side looks at the file of the other one before a byte goes.
 */

enum { NO_JOIN = 69, NO_PIPE = 73, FAILED_HERE = 1 };
enum { JOIN_MS = 25000, WRITE_MS = 10000, PATH_ROOM = 4200 };

static bool image_of(HANDLE process, wchar_t path[PATH_ROOM]) {
  DWORD len = PATH_ROOM;
  return QueryFullProcessImageNameW(process, 0, path, &len) != 0;
}

/* The program at the other end is this one: the same file. */
static bool same_program(ULONG process) {
  static wchar_t mine[PATH_ROOM];
  static wchar_t theirs[PATH_ROOM];
  HANDLE other = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process);
  bool same = other != NULL && image_of(GetCurrentProcess(), mine) && image_of(other, theirs) &&
              CompareStringOrdinal(mine, -1, theirs, -1, TRUE) == CSTR_EQUAL;
  if (other != NULL) (void)CloseHandle(other);
  return same;
}

static bool path_of(const char *name, wchar_t path[160]) {
  wchar_t *wide = widen(name);
  bool good = wide != NULL && pipe_name(wide, path);
  free(wide);
  return good;
}

HANDLE bridge_join(const char *name) {
  wchar_t path[160];
  ULONG process = 0;
  if (!path_of(name, path)) return INVALID_HANDLE_VALUE;
  HANDLE pipe = pipe_open(path, JOIN_MS);
  if (pipe == INVALID_HANDLE_VALUE) return pipe;
  if (GetNamedPipeServerProcessId(pipe, &process) && same_program(process)) return pipe;
  (void)CloseHandle(pipe);
  return INVALID_HANDLE_VALUE;
}

/* What the Core says goes on. Its end is the end of the connection, and so of what is pressed. */
static DWORD WINAPI carry_in(void *given) {
  HANDLE pipe = given;
  static unsigned char part[16384];
  for (;;) {
    long got = input_read(part, sizeof part);
    if (got <= 0 || !pipe_write(pipe, part, (size_t)got, WRITE_MS)) break;
    wipe(part, (size_t)got);
  }
  wipe(part, sizeof part);
  /* The last lines arrive first. */
  (void)FlushFileBuffers(pipe);
  (void)DisconnectNamedPipe(pipe);
  return 0;
}

static int carry(HANDLE pipe) {
  static unsigned char part[65536];
  HANDLE in = CreateThread(NULL, 0, carry_in, pipe, 0, NULL);
  if (in == NULL) return FAILED_HERE;
  for (;;) {
    long got = pipe_read(pipe, part, sizeof part, INFINITE);
    if (got <= 0 || !output_write(part, (size_t)got, now_ms() + WRITE_MS)) break;
  }
  /* The other thread can wait for more, and the end of this process ends it. */
  (void)CloseHandle(in);
  return 0;
}

int bridge_run(const char *name) {
  wchar_t path[160];
  int64_t until = now_ms() + JOIN_MS;
  int code = NO_JOIN;
  if (!path_of(name, path)) return NO_PIPE;
  HANDLE pipe = pipe_serve(path, true);
  if (pipe == INVALID_HANDLE_VALUE) return NO_PIPE;
  for (;;) {
    int64_t left = until - now_ms();
    ULONG process = 0;
    if (left <= 0 || !pipe_accept(pipe, (DWORD)left)) break;
    if (GetNamedPipeClientProcessId(pipe, &process) && same_program(process)) {
      code = carry(pipe);
      break;
    }
    (void)DisconnectNamedPipe(pipe);
  }
  (void)CloseHandle(pipe);
  return code;
}

bool own_sid(char *into, size_t room) {
  union {
    TOKEN_USER user;
    unsigned char room[SECURITY_MAX_SID_SIZE + sizeof(TOKEN_USER)];
  } is;
  DWORD size = 0;
  HANDLE token = NULL;
  char *text = NULL;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
  bool good = GetTokenInformation(token, TokenUser, &is, sizeof is, &size) != 0 &&
              ConvertSidToStringSidA(is.user.User.Sid, &text) != 0 && strlen(text) < room;
  if (good) strcpy(into, text);
  if (text != NULL) (void)LocalFree(text);
  (void)CloseHandle(token);
  return good;
}
