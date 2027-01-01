#include "view.h"

#include <string.h>

/*
 * A window with more rights than this program takes no input from it, and Windows says so to nobody:
 * `SendInput` answers as if all went well. So the rights are compared before (L23 §5.11).
 */

/* The integrity of a process. -1: it does not let this program look, so it has more rights. */
static int64_t integrity(HANDLE process) {
  union {
    TOKEN_MANDATORY_LABEL label;
    unsigned char room[128];
  } is;
  DWORD size = 0;
  HANDLE token = NULL;
  int64_t level = -1;
  if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return -1;
  if (GetTokenInformation(token, TokenIntegrityLevel, &is, sizeof is, &size)) {
    PSID sid = is.label.Label.Sid;
    level = *GetSidSubAuthority(sid, (DWORD)(*GetSidSubAuthorityCount(sid) - 1));
  }
  (void)CloseHandle(token);
  return level;
}

static bool stronger(HWND window) {
  DWORD process = 0;
  if (window == NULL || GetWindowThreadProcessId(window, &process) == 0 || process == GetCurrentProcessId())
    return false;
  HANDLE other = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process);
  /* A process that ended a moment ago is no reason. */
  if (other == NULL) return GetLastError() == ERROR_ACCESS_DENIED;
  int64_t theirs = integrity(other);
  bool is = theirs == -1 || theirs > integrity(GetCurrentProcess());
  (void)CloseHandle(other);
  return is;
}

enum outcome view_target(struct view *v, bool at_keys, int32_t x, int32_t y) {
  POINT at = {x, y};
  if (v->lost || presence_here() != PRESENT) return FAILED;
  return stronger(at_keys ? GetForegroundWindow() : WindowFromPoint(at)) ? ELEVATED : DONE;
}
