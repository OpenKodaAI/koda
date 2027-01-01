/*
 * koda-git-credential <call folder> get
 *
 * Git's credential helper on a Windows host (L20 §5.6). It holds no rule and no secret: it hands
 * the request of Git to the pipe that the file `pipe` in the call folder names, and copies the
 * answer. The Core decides behind that pipe. Other systems use a script of the POSIX shell.
 */
#include "../common/platform.h"
#include "../common/selftest.h"
#include "../win32/text.h"

#include <windows.h>
#include <stdlib.h>
#include <string.h>


enum { NAME = 200, REQUEST = 16384, ANSWER = 16384, PATIENCE = 5000 };

/* `koda-git-…`: letters, digits and dashes, so the name leads to no other place. */
static bool pipe_name(const char *folder, char out[NAME + 16]) {
  static const char prefix[] = "\\\\.\\pipe\\";
  struct bytes name = {0};
  char path[4200];
  size_t len = strlen(folder);
  if (len > 4096) return false;
  memcpy(path, folder, len);
  memcpy(path + len, "\\pipe", sizeof "\\pipe");
  bool good = read_private_file(path, &name, NAME) && name.len > 9 &&
              memcmp(name.data, "koda-git-", 9) == 0;
  for (size_t i = 0; good && i < name.len; i++) {
    unsigned char c = name.data[i];
    good = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
  }
  if (good) {
    memcpy(out, prefix, sizeof prefix - 1);
    memcpy(out + sizeof prefix - 1, name.data, name.len);
    out[sizeof prefix - 1 + name.len] = '\0';
  }
  bytes_free(&name);
  return good;
}

static HANDLE join(const char *name) {
  wchar_t *wide = widen(name);
  HANDLE pipe = INVALID_HANDLE_VALUE;
  if (wide == NULL) return pipe;
  /* The server learns who connects, and may not act as this user. */
  if (WaitNamedPipeW(wide, PATIENCE))
    pipe = CreateFileW(wide, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING,
                       SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
  free(wide);
  return pipe;
}

static bool ask(HANDLE pipe) {
  struct bytes text = {0};
  unsigned char part[4096];
  DWORD put = 0;
  DWORD got = 0;
  long in = 0;
  bool good = true;
  while (good && (in = input_read(part, sizeof part)) > 0)
    good = bytes_add(&text, part, (size_t)in, REQUEST);
  good = good && in == 0 && bytes_text(&text, "\n\n", REQUEST + 2) &&
         WriteFile(pipe, text.data, (DWORD)text.len, &put, NULL) && put == text.len;
  bytes_free(&text);
  while (good && ReadFile(pipe, part, sizeof part, &got, NULL) && got > 0)
    good = bytes_add(&text, part, got, ANSWER);
  good = good && output_write(text.data, text.len, now_ms() + PATIENCE);
  wipe(part, sizeof part);
  bytes_free(&text);
  return good;
}

int helper(int count, char **args) {
  char name[NAME + 16];
  if (count == 2 && strcmp(args[1], "selftest") == 0) return selftest("koda-git-credential", "");
  if (count != 3) return 1;
  /* Git also says what to store and to erase. Nothing is kept here. */
  if (strcmp(args[2], "get") != 0) return 0;
  if (!platform_start() || !pipe_name(args[1], name)) return 1;
  HANDLE pipe = join(name);
  if (pipe == INVALID_HANDLE_VALUE) return 1;
  bool good = ask(pipe);
  (void)CloseHandle(pipe);
  return good ? 0 : 1;
}
