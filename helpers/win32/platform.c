#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
/* Not before windows.h. */
#include <bcrypt.h>

#include "../common/platform.h"
#include "text.h"

#include <stdlib.h>
#include <string.h>
#include <wchar.h>

int wmain(int count, wchar_t **wide) {
  char **args = calloc((size_t)count + 1, sizeof *args);
  if (args == NULL) return 2;
  for (int i = 0; i < count; i++)
    if ((args[i] = narrow(wide[i])) == NULL) return 2;
  int code = helper(count, args);
  for (int i = 0; i < count; i++) free(args[i]);
  free(args);
  return code;
}

bool platform_start(void) {
  WSADATA ignored;
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
  if (GetStdHandle(STD_INPUT_HANDLE) == NULL || GetStdHandle(STD_OUTPUT_HANDLE) == NULL)
    return false;
  return WSAStartup(MAKEWORD(2, 2), &ignored) == 0;
}

int64_t now_ms(void) { return (int64_t)GetTickCount64(); }

bool random_bytes(void *out, size_t len) {
  return BCryptGenRandom(NULL, out, (ULONG)len, BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0;
}

static bool ready(SOCKET s, SHORT event, int64_t deadline) {
  for (;;) {
    INT wait = -1;
    if (deadline > 0) {
      int64_t left = deadline - now_ms();
      if (left <= 0) return false;
      wait = left > INT_MAX ? INT_MAX : (INT)left;
    }
    WSAPOLLFD p = {s, event, 0};
    int n = WSAPoll(&p, 1, wait);
    if (n < 0) return false;
    if (n > 0) return (p.revents & POLLNVAL) == 0;
  }
}

/*
 * Another thread ends a wait with `shutdown` (`line_cut`). WSAPoll does not wake for that, but the
 * next call on the socket fails. So a wait returns after `LOOK` too, and its caller tries again.
 */
enum { LOOK = 250 };

static bool look(SOCKET s, SHORT event, int64_t deadline) {
  INT wait = LOOK;
  if (deadline > 0) {
    int64_t left = deadline - now_ms();
    if (left <= 0) return false;
    if (left < LOOK) wait = (INT)left;
  }
  WSAPOLLFD p = {s, event, 0};
  int n = WSAPoll(&p, 1, wait);
  return n == 0 || (n > 0 && (p.revents & POLLNVAL) == 0);
}

sock connect_port(uint16_t port, int64_t deadline) {
  struct sockaddr_in to;
  u_long on = 1;
  int failure = 0;
  int len = sizeof failure;
  memset(&to, 0, sizeof to);
  to.sin_family = AF_INET;
  to.sin_port = htons(port);
  to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  SOCKET s = WSASocketW(AF_INET, SOCK_STREAM, IPPROTO_TCP, NULL, 0, WSA_FLAG_NO_HANDLE_INHERIT);
  if (s == INVALID_SOCKET) return NO_SOCKET;
  if (ioctlsocket(s, (long)FIONBIO, &on) == 0) {
    if (connect(s, (const struct sockaddr *)&to, sizeof to) == 0) return s;
    if (WSAGetLastError() == WSAEWOULDBLOCK && ready(s, POLLOUT, deadline) &&
        getsockopt(s, SOL_SOCKET, SO_ERROR, (char *)&failure, &len) == 0 && failure == 0)
      return s;
  }
  (void)closesocket(s);
  return NO_SOCKET;
}

sock connect_path(const char *path, int64_t deadline) {
  (void)path;
  (void)deadline;
  return NO_SOCKET;
}

void close_socket(sock s) {
  if (s != NO_SOCKET) (void)closesocket(s);
}

long socket_read(sock s, void *into, size_t len, int64_t deadline) {
  for (;;) {
    if (!look(s, POLLIN, deadline)) return -1;
    int got = recv(s, into, len > INT_MAX ? INT_MAX : (int)len, 0);
    if (got >= 0) return got;
    if (WSAGetLastError() != WSAEWOULDBLOCK) return -1;
  }
}

bool socket_write(sock s, const void *from, size_t len, int64_t deadline) {
  const char *at = from;
  while (len > 0) {
    if (!look(s, POLLOUT, deadline)) return false;
    int put = send(s, at, len > INT_MAX ? INT_MAX : (int)len, 0);
    if (put > 0) {
      at += put;
      len -= (size_t)put;
    } else if (WSAGetLastError() != WSAEWOULDBLOCK) {
      return false;
    }
  }
  return true;
}

long input_read(void *into, size_t len) {
  DWORD got = 0;
  if (ReadFile(GetStdHandle(STD_INPUT_HANDLE), into, len > 65536 ? 65536 : (DWORD)len, &got, NULL))
    return (long)got;
  return GetLastError() == ERROR_BROKEN_PIPE || GetLastError() == ERROR_HANDLE_EOF ? 0 : -1;
}

struct delivery {
  const unsigned char *at;
  size_t len;
};

static DWORD WINAPI deliver(void *given) {
  struct delivery *d = given;
  while (d->len > 0) {
    DWORD put = 0;
    DWORD now = d->len > 65536 ? 65536 : (DWORD)d->len;
    if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), d->at, now, &put, NULL) || put == 0) return 1;
    d->at += put;
    d->len -= put;
  }
  return 0;
}

/* A write to a pipe has no deadline of its own, so another thread does it. */
bool output_write(const void *from, size_t len, int64_t deadline) {
  struct delivery d = {from, len};
  int64_t left = deadline - now_ms();
  DWORD code = 1;
  HANDLE thread = left > 0 ? CreateThread(NULL, 0, deliver, &d, 0, NULL) : NULL;
  if (thread == NULL) return false;
  if (WaitForSingleObject(thread, (DWORD)left) != WAIT_OBJECT_0) {
    /* The thread still reads `d` and `from`, so the program ends here and says nothing else. */
    TerminateProcess(GetCurrentProcess(), 2);
  }
  bool good = GetExitCodeThread(thread, &code) && code == 0;
  (void)CloseHandle(thread);
  return good;
}

bool absolute_path(const char *path) {
  bool letter = (path[0] >= 'A' && path[0] <= 'Z') || (path[0] >= 'a' && path[0] <= 'z');
  return letter && path[1] == ':' && (path[2] == '\\' || path[2] == '/') && strlen(path) <= 4096;
}

/* The final path of an open file is the one that was asked for, so no link led to it. */
static bool led_here(HANDLE file, const wchar_t *asked) {
  static const wchar_t prefix[] = L"\\\\?\\";
  wchar_t plain[4200];
  wchar_t real[4200];
  DWORD a = GetFullPathNameW(asked, 4200, plain, NULL);
  DWORD b = GetFinalPathNameByHandleW(file, real, 4200, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  if (a == 0 || a >= 4200 || b < 4 || b >= 4200 || wcsncmp(real, prefix, 4) != 0) return false;
  return CompareStringOrdinal(plain, -1, real + 4, -1, TRUE) == CSTR_EQUAL;
}

bool read_private_file(const char *path, struct bytes *into, size_t limit) {
  BY_HANDLE_FILE_INFORMATION info;
  unsigned char part[256];
  DWORD got = 0;
  bool good = false;
  wchar_t *wide = absolute_path(path) ? widen(path) : NULL;
  if (wide == NULL) return false;
  /* Nobody can write or replace the file while this handle is open. */
  HANDLE file = CreateFileW(wide, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (file != INVALID_HANDLE_VALUE) {
    if (GetFileType(file) == FILE_TYPE_DISK && GetFileInformationByHandle(file, &info) &&
        (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)) == 0 &&
        info.nNumberOfLinks == 1 && info.nFileSizeHigh == 0 && info.nFileSizeLow <= limit &&
        led_here(file, wide)) {
      while ((good = ReadFile(file, part, sizeof part, &got, NULL) != 0) && got > 0 &&
             (good = bytes_add(into, part, got, limit))) {
      }
      good = good && into->len == info.nFileSizeLow;
    }
    (void)CloseHandle(file);
  }
  wipe(part, sizeof part);
  free(wide);
  return good;
}
