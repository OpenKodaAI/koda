/*
 * A program of Windows that stands for one of this computer (`relay.ts`), for wine. It tells the
 * test its command line, its folder and one variable, and then passes the streams on. It ends with
 * its output. When it is killed, the test sees its connection end. The port stands in `<name>.port`.
 */
#include <winsock2.h>
#include <windows.h>

static SOCKET test;

static void tell(const wchar_t *text) {
  static char bytes[98304];
  int size = WideCharToMultiByte(CP_UTF8, 0, text, -1, bytes, sizeof bytes - 1, NULL, NULL);
  if (size > 0) bytes[size - 1] = '\n';
  (void)send(test, bytes, size > 0 ? size : 0, 0);
}

static DWORD WINAPI input(void *unused) {
  char part[4096];
  DWORD got;
  (void)unused;
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), part, sizeof part, &got, NULL) && got > 0)
    if (send(test, part, (int)got, 0) < 0) break;
  (void)shutdown(test, SD_SEND);
  return 0;
}

int main(void) {
  static wchar_t text[32768];
  char part[4096];
  WSADATA started;
  DWORD put, length = GetModuleFileNameW(NULL, text, MAX_PATH);
  struct sockaddr_in to = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  if (length < 5 || length >= MAX_PATH || WSAStartup(0x0202, &started) != 0) return 126;
  lstrcpyW(text + length - 4, L".port");
  HANDLE file = CreateFileW(text, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  if (file == INVALID_HANDLE_VALUE || !ReadFile(file, part, 5, &put, NULL)) return 126;
  for (DWORD at = 0; at < put; at++) to.sin_port = (u_short)(to.sin_port * 10 + (part[at] - '0'));
  to.sin_port = htons(to.sin_port);
  test = socket(AF_INET, SOCK_STREAM, 0);
  if (connect(test, (struct sockaddr *)&to, sizeof to) != 0) return 126;
  tell(GetCommandLineW());
  text[GetCurrentDirectoryW(32768, text)] = 0;
  tell(text);
  text[GetEnvironmentVariableW(L"CLAUDE_CONFIG_DIR", text, 32768)] = 0;
  tell(text);
  (void)CreateThread(NULL, 0, input, NULL, 0, NULL);
  for (int got; (got = recv(test, part, sizeof part, 0)) > 0;)
    if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), part, (DWORD)got, &put, NULL)) break;
  ExitProcess(0);
}
