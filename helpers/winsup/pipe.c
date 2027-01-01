#include "pipe.h"

#include <aclapi.h>
#include <sddl.h>
#include <stdlib.h>
#include <wchar.h>
#include <string.h>

#include "../common/platform.h"

bool pipe_name(const wchar_t *name, wchar_t out[160]) {
  return plain_name(name) && swprintf(out, 160, L"\\\\.\\pipe\\koda-%ls", name) > 0;
}

/* The user of this process, as `TOKEN_USER`. */
static TOKEN_USER *me(void) {
  HANDLE token;
  DWORD size = 0;
  TOKEN_USER *user = NULL;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return NULL;
  (void)GetTokenInformation(token, TokenUser, NULL, 0, &size);
  if (size > 0) user = malloc(size);
  if (user != NULL && !GetTokenInformation(token, TokenUser, user, size, &size)) {
    free(user);
    user = NULL;
  }
  (void)CloseHandle(token);
  return user;
}

PSECURITY_DESCRIPTOR only_us(void) {
  wchar_t text[400];
  wchar_t *sid = NULL;
  PSECURITY_DESCRIPTOR made = NULL;
  TOKEN_USER *user = me();
  if (user != NULL && ConvertSidToStringSidW(user->User.Sid, &sid)) {
    /* Owner, and full access that also what lies below inherits: the user and the system. */
    int len = swprintf(text, 400, L"O:%lsD:P(A;OICI;FA;;;%ls)(A;OICI;FA;;;SY)", sid, sid);
    if (len > 0 && len < 400)
      (void)ConvertStringSecurityDescriptorToSecurityDescriptorW(text, SDDL_REVISION_1, &made, NULL);
    (void)LocalFree(sid);
  }
  free(user);
  return made;
}

HANDLE pipe_serve(const wchar_t *path, bool first) {
  SECURITY_ATTRIBUTES who = {sizeof who, only_us(), FALSE};
  if (who.lpSecurityDescriptor == NULL) return INVALID_HANDLE_VALUE;
  HANDLE pipe = CreateNamedPipeW(
      path, PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
      PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES,
      65536, 65536, 0, &who);
  (void)LocalFree(who.lpSecurityDescriptor);
  return pipe;
}

/* Waits for one operation. On a timeout it is cancelled, so nothing writes into `o` later. */
static bool settled(HANDLE pipe, OVERLAPPED *o, BOOL now, DWORD ms, DWORD *count) {
  if (!now && GetLastError() != ERROR_IO_PENDING) return false;
  bool late = !now && WaitForSingleObject(o->hEvent, ms) != WAIT_OBJECT_0;
  if (late) (void)CancelIoEx(pipe, o);
  BOOL good = GetOverlappedResult(pipe, o, count, TRUE);
  if (late && !good) SetLastError(WAIT_TIMEOUT);
  return good != 0;
}

static bool prepared(OVERLAPPED *o) {
  memset(o, 0, sizeof *o);
  o->hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
  return o->hEvent != NULL;
}

static void done_with(OVERLAPPED *o) {
  DWORD code = GetLastError();
  (void)CloseHandle(o->hEvent);
  SetLastError(code);
}

bool pipe_accept(HANDLE pipe, DWORD ms) {
  OVERLAPPED o;
  DWORD ignored;
  if (!prepared(&o)) return false;
  BOOL now = ConnectNamedPipe(pipe, &o);
  bool good = (!now && GetLastError() == ERROR_PIPE_CONNECTED) || settled(pipe, &o, now, ms, &ignored);
  done_with(&o);
  return good;
}

/* Whoever took the name first could read a request with secrets in it. */
static bool served_by_us(HANDLE pipe) {
  PSID owner = NULL;
  PSECURITY_DESCRIPTOR about = NULL;
  TOKEN_USER *user = me();
  bool good = user != NULL &&
              GetSecurityInfo(pipe, SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &owner, NULL, NULL, NULL,
                              &about) == ERROR_SUCCESS &&
              owner != NULL && EqualSid(owner, user->User.Sid);
  if (about != NULL) (void)LocalFree(about);
  free(user);
  if (!good) SetLastError(ERROR_ACCESS_DENIED);
  return good;
}

HANDLE pipe_open(const wchar_t *path, DWORD ms) {
  int64_t deadline = now_ms() + ms;
  for (;;) {
    HANDLE pipe = CreateFileW(path, GENERIC_READ | GENERIC_WRITE | READ_CONTROL, 0, NULL, OPEN_EXISTING,
                              FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS, NULL);
    if (pipe != INVALID_HANDLE_VALUE) {
      if (served_by_us(pipe)) return pipe;
      (void)CloseHandle(pipe);
      SetLastError(ERROR_ACCESS_DENIED);
      return INVALID_HANDLE_VALUE;
    }
    int64_t left = deadline - now_ms();
    if (GetLastError() != ERROR_PIPE_BUSY || left <= 0) return INVALID_HANDLE_VALUE;
    if (!WaitNamedPipeW(path, (DWORD)left)) return INVALID_HANDLE_VALUE;
  }
}

long pipe_read(HANDLE pipe, void *into, size_t len, DWORD ms) {
  OVERLAPPED o;
  DWORD got = 0;
  if (!prepared(&o)) return -1;
  BOOL now = ReadFile(pipe, into, len > 65536 ? 65536 : (DWORD)len, NULL, &o);
  bool good = settled(pipe, &o, now, ms, &got);
  bool end = !good && GetLastError() == ERROR_BROKEN_PIPE;
  done_with(&o);
  return good ? (long)got : end ? 0 : -1;
}

bool pipe_write(HANDLE pipe, const void *from, size_t len, DWORD ms) {
  const char *at = from;
  while (len > 0) {
    OVERLAPPED o;
    DWORD put = 0;
    if (!prepared(&o)) return false;
    BOOL now = WriteFile(pipe, at, len > 65536 ? 65536 : (DWORD)len, NULL, &o);
    bool good = settled(pipe, &o, now, ms, &put) && put > 0;
    done_with(&o);
    if (!good) return false;
    at += put;
    len -= put;
  }
  return true;
}
