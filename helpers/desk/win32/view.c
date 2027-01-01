#include "view.h"

#include <string.h>

#include "../desk.h"

/* The windows of this program, and what Windows tells them. All of it is on one thread. */

enum { LOOK_MS = 200 };

static struct view *current;

static LRESULT CALLBACK hear_windows(HWND window, UINT what, WPARAM w, LPARAM l) {
  switch (what) {
  case WM_DISPLAYCHANGE:
    if (current != NULL) current->displays_changed = true;
    break;
  case WM_ENDSESSION:
    if (current != NULL && w != 0) current->lost = true;
    if (w != 0) desk_ended = 1;
    return 0;
  default:
    break;
  }
  return DefWindowProcW(window, what, w, l);
}

static LRESULT CALLBACK hear_stop(HWND window, UINT what, WPARAM w, LPARAM l) {
  /* A click on it leaves the window of the person where it is. */
  if (what == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
  if ((what == WM_LBUTTONDOWN || what == WM_HOTKEY) && current != NULL) {
    current->stop_pressed = true;
    return 0;
  }
  return DefWindowProcW(window, what, w, l);
}

bool view_open(struct view *v) {
  HINSTANCE here = GetModuleHandleW(NULL);
  WNDCLASSW ear = {.lpfnWndProc = hear_windows, .hInstance = here, .lpszClassName = L"KodaDeskEar"};
  memset(v, 0, sizeof *v);
  if (presence_here() != PRESENT) return false;
  if (RegisterClassW(&ear) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) return false;
  if (!sign_classes(here, hear_stop)) return false;
  /* A window that only takes messages would not hear what Windows tells all of them. */
  v->ear = CreateWindowExW(WS_EX_TOOLWINDOW, L"KodaDeskEar", L"", WS_POPUP, 0, 0, 0, 0, NULL, NULL, here, NULL);
  v->reachable = v->ear != NULL;
  current = v;
  return v->reachable;
}

void view_close(struct view *v) {
  sign_hide(v);
  if (v->ear != NULL) (void)DestroyWindow(v->ear);
  v->ear = NULL;
  current = NULL;
}

/* The screen was locked, unlocked, or Windows asks for rights on a desktop of its own. */
static void look_at_desktop(struct view *v) {
  if (now_ms() - v->looked_at < LOOK_MS) return;
  v->looked_at = now_ms();
  bool reachable = presence_here() == PRESENT;
  if (reachable != v->reachable) v->displays_changed = true;
  v->reachable = reachable;
}

void view_wait(struct view *v, struct peer *p, int64_t ms, struct news *out) {
  MSG one;
  DWORD came = MsgWaitForMultipleObjectsEx(1, &p->given, (DWORD)ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
  /* Not more than there can be at one time, so that nobody keeps this program from its peer. */
  for (int i = 0; i < 100 && PeekMessageW(&one, NULL, 0, 0, PM_REMOVE); i++) {
    if (one.message == WM_QUIT) v->lost = true;
    (void)DispatchMessageW(&one);
  }
  out->peer = came == WAIT_FAILED || WaitForSingleObject(p->given, 0) == WAIT_OBJECT_0;
  look_at_desktop(v);
  sign_care(v);
  out->stop = v->stop_pressed;
  out->displays = v->displays_changed;
  v->stop_pressed = v->displays_changed = false;
}

const char *view_none(void) { return "no-person"; }
bool view_lost(const struct view *v) { return v->lost; }
bool view_moves(const struct view *v) {
  (void)v;
  return true;
}
void view_watch(struct view *v) { v->displays_changed = false; }

/* Windows asks nobody. What it can keep from this program is one window, never the screen. */
const char *view_permission(struct view *v, bool screen) {
  (void)v;
  (void)screen;
  return "unsupported";
}
void view_ask(struct view *v, bool screen) {
  (void)v;
  (void)screen;
}
