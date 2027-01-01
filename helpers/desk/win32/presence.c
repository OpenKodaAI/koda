#include "view.h"

#include <stdlib.h>
#include <wchar.h>
#include <wtsapi32.h>

/*
 * Whether a person can see the screen now. While it is locked, or while Windows asks for rights, the
 * desktop that takes the input is another one, which this program may not even open (L24b §5.30).
 */

/* `WTSINFOEXW` of wtsapi32.h, which not every compiler has. */
struct session_info {
  DWORD level;
  struct {
    ULONG id;
    WTS_CONNECTSTATE_CLASS state;
    LONG flags;
    WCHAR station[33];
    WCHAR user[21];
    WCHAR domain[18];
    LARGE_INTEGER times[5];
    DWORD counts[6];
  } one;
};
enum { SESSION_INFO = 25, IS_LOCKED = 0 };

static bool name_of(HDESK desk, wchar_t name[64]) {
  DWORD size = 0;
  return desk != NULL && GetUserObjectInformationW(desk, UOI_NAME, name, 64 * sizeof *name, &size) != 0;
}

/* Keys and pointer go to the desktop of this program, and not to one that covers it. */
static bool in_front(void) {
  wchar_t mine[64];
  wchar_t front[64];
  HDESK desk = OpenInputDesktop(0, FALSE, DESKTOP_READOBJECTS);
  bool good = name_of(desk, front) && name_of(GetThreadDesktop(GetCurrentThreadId()), mine) &&
              _wcsicmp(mine, front) == 0;
  if (desk != NULL) (void)CloseDesktop(desk);
  return good;
}

static bool same_user(DWORD session, const wchar_t *of) {
  wchar_t *name = NULL;
  DWORD size = 0;
  if (of == NULL) return true;
  bool same = WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, session, WTSUserName, &name, &size) != 0 &&
              name != NULL && _wcsicmp(name, of) == 0;
  if (name != NULL) WTSFreeMemory(name);
  return same;
}

/* `of`: the session has to be the one of this user. Null: it is the one of this process. */
static enum presence state_of(DWORD session, const wchar_t *of) {
  struct session_info *info = NULL;
  WTS_CONNECTSTATE_CLASS *state = NULL;
  DWORD size = 0;
  enum presence is = NOBODY;
  if (!same_user(session, of)) return NOBODY;
  SetLastError(ERROR_SUCCESS);
  if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, session, (WTS_INFO_CLASS)SESSION_INFO,
                                  (wchar_t **)&info, &size)) {
    if (info != NULL && size >= sizeof *info && info->level == 1 && info->one.state == WTSActive)
      is = info->one.flags == IS_LOCKED ? LOCKED : PRESENT;
  } else if (GetLastError() == ERROR_SUCCESS) {
    /* Wine does not know the question, and names no failure. There the desktop has to tell. */
    if (WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, session, WTSConnectState, (wchar_t **)&state, &size) &&
        state != NULL && size >= sizeof *state && *state == WTSActive)
      is = PRESENT;
  }
  if (info != NULL) WTSFreeMemory(info);
  if (state != NULL) WTSFreeMemory(state);
  return is;
}

enum presence presence_here(void) {
  DWORD session = 0;
  USEROBJECTFLAGS flags = {0};
  DWORD size = 0;
  /* A service has a window station that no screen shows. */
  if (!ProcessIdToSessionId(GetCurrentProcessId(), &session) || session == 0) return NOBODY;
  if (!GetUserObjectInformationW(GetProcessWindowStation(), UOI_FLAGS, &flags, sizeof flags, &size) ||
      (flags.dwFlags & WSF_VISIBLE) == 0)
    return NOBODY;
  enum presence is = state_of(session, NULL);
  return is == PRESENT && !in_front() ? LOCKED : is;
}

enum presence presence_of_user(void) {
  wchar_t me[257];
  DWORD len = 257;
  WTS_SESSION_INFOW *all = NULL;
  DWORD count = 0;
  enum presence best = NOBODY;
  if (!GetUserNameW(me, &len) ||
      !WTSEnumerateSessionsW(WTS_CURRENT_SERVER_HANDLE, 0, 1, &all, &count))
    return NOBODY;
  for (DWORD i = 0; i < count; i++) {
    if (all[i].State != WTSActive || all[i].SessionId == 0) continue;
    enum presence is = state_of(all[i].SessionId, me);
    if (is > best) best = is;
  }
  WTSFreeMemory(all);
  return best;
}
