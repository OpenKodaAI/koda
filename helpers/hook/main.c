/*
 * koda-hook: `mcp` and `pre-tool-use` do what `src/core/host/runtime-helper-entry.ts` does, on a
 * host where Koda has no Node program. They fail closed: the hook denies or exits with 2, `mcp`
 * exits with 1, and neither one says why on its output. `supervise` is for POSIX hosts only.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../common/selftest.h"
#include "relay.h"
#ifndef _WIN32
#include "../supervise/supervise.h"
#endif

enum { TOKEN_FILE = 256 };

static bool port_number(const char *text, uint16_t *out) {
  size_t len = strlen(text);
  long value = 0;
  if (len == 0 || len > 5) return false;
  for (size_t i = 0; i < len; i++) {
    if (text[i] < '0' || text[i] > '9') return false;
    value = value * 10 + (text[i] - '0');
  }
  *out = (uint16_t)value;
  return value >= 1 && value <= 65535;
}

/* `--socket <path>` or `--port <n>`, then `--token-file <path>` or the environment. */
static bool options(struct bridge *b, int count, char **args) {
  struct bytes token = {0};
  bool good = false;
  if (count != 2 && count != 4) return false;
  if (strcmp(args[0], "--socket") == 0 && absolute_path(args[1])) b->path = args[1];
  else if (strcmp(args[0], "--port") != 0 || !port_number(args[1], &b->port)) return false;
  if (count == 4) {
    good = strcmp(args[2], "--token-file") == 0 && read_private_file(args[3], &token, TOKEN_FILE) &&
           bridge_token(b, (const char *)token.data, token.len);
  } else {
    char *given = getenv("KODA_BRIDGE_TOKEN");
    good = given != NULL && bridge_token(b, given, strlen(given));
    if (given != NULL) wipe(given, strlen(given));
  }
  bytes_free(&token);
  return good;
}

int helper(int count, char **args) {
  struct bridge b;
  memset(&b, 0, sizeof b);
  count--;
  args++;
  if (count == 1 && strcmp(args[0], "selftest") == 0) return selftest("koda-hook", "");
#ifndef _WIN32
  if (count > 0 && strcmp(args[0], "supervise") == 0)
    return platform_start() ? supervise(count - 1, args + 1) : 125;
#endif
  bool mcp = count > 0 && strcmp(args[0], "mcp") == 0;
  if (mcp || (count > 0 && strcmp(args[0], "pre-tool-use") == 0)) {
    count--;
    args++;
  }
  if (!platform_start()) return mcp ? 1 : 2;
  bool ready = options(&b, count, args);
  int code = mcp ? (ready ? relay_mcp(&b) : 1) : (ready ? relay_hook(&b) : relay_deny());
  wipe(&b, sizeof b);
  return code;
}
