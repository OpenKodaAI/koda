#include "view.h"

#include <shellscalingapi.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "../../win32/text.h"

/*
 * What the person at the screen sees while an agent uses it: who and what, and a Stop. No picture
 * shows it from Windows 10 2004 on. Every click but one on the Stop goes through it.
 */

enum { DARK = RGB(0x1f, 0x1f, 0x1f), LIGHT = RGB(0xff, 0xff, 0xff), RED = RGB(0xc6, 0x28, 0x28) };
enum { GAP = 10, LETTERS = 14, NORMAL_DPI = 96, RAISE_MS = 1000, STOP_KEYS = 1 };
#ifndef WDA_EXCLUDEFROMCAPTURE
#define WDA_EXCLUDEFROMCAPTURE 0x00000011
#endif

static WNDPROC stop_does;

static void paint(HWND window, COLORREF behind) {
  const struct view *v = (const struct view *)GetWindowLongPtrW(window, GWLP_USERDATA);
  PAINTSTRUCT p;
  RECT all;
  HDC on = BeginPaint(window, &p);
  if (on == NULL) return;
  HBRUSH brush = CreateSolidBrush(behind);
  if (GetClientRect(window, &all) && brush != NULL) (void)FillRect(on, &all, brush);
  if (brush != NULL) (void)DeleteObject(brush);
  if (v != NULL) {
    HGDIOBJ before = SelectObject(on, v->font);
    (void)SetTextColor(on, LIGHT);
    (void)SetBkMode(on, TRANSPARENT);
    (void)DrawTextW(on, window == v->stop ? v->stop_says : v->says, -1, &all,
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX);
    (void)SelectObject(on, before);
  }
  (void)EndPaint(window, &p);
}

static LRESULT CALLBACK words_do(HWND window, UINT what, WPARAM w, LPARAM l) {
  if (what == WM_PAINT) {
    paint(window, DARK);
    return 0;
  }
  return DefWindowProcW(window, what, w, l);
}
static LRESULT CALLBACK button_does(HWND window, UINT what, WPARAM w, LPARAM l) {
  if (what == WM_PAINT) {
    paint(window, RED);
    return 0;
  }
  return stop_does(window, what, w, l);
}

bool sign_classes(HINSTANCE here, WNDPROC stop) {
  WNDCLASSW words = {.lpfnWndProc = words_do, .hInstance = here, .lpszClassName = L"KodaDeskSign"};
  WNDCLASSW button = {.lpfnWndProc = button_does, .hInstance = here, .lpszClassName = L"KodaDeskStop"};
  stop_does = stop;
  button.hCursor = LoadCursorW(NULL, IDC_HAND);
  return (RegisterClassW(&words) != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS) &&
         (RegisterClassW(&button) != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS);
}

static void copy_words(const char *from, wchar_t *into, size_t room, size_t shown) {
  wchar_t *wide = widen(from);
  size_t len = wide == NULL ? 0 : wcslen(wide);
  if (len > shown) len = shown;
  if (len >= room) len = room - 1;
  /* Not half of a character. */
  if (len > 0 && wide != NULL && IS_HIGH_SURROGATE(wide[len - 1])) len--;
  if (len > 0) wmemcpy(into, wide, len);
  into[len] = 0;
  for (wchar_t *c = into; *c != 0; c++)
    if (*c < L' ') *c = L' ';
  free(wide);
}

static HWND window(struct view *v, const wchar_t *kind, DWORD more, const RECT *at) {
  HWND made = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | more, kind, L"Koda", WS_POPUP,
                              at->left, at->top, at->right - at->left, at->bottom - at->top, NULL, NULL,
                              GetModuleHandleW(NULL), NULL);
  if (made == NULL) return NULL;
  (void)SetWindowLongPtrW(made, GWLP_USERDATA, (LONG_PTR)v);
  if ((more & WS_EX_LAYERED) != 0) (void)SetLayeredWindowAttributes(made, 0, 255, LWA_ALPHA);
  /* An older Windows has no such word. A picture shows the sign there, as one of an X server does. */
  (void)SetWindowDisplayAffinity(made, WDA_EXCLUDEFROMCAPTURE);
  (void)ShowWindow(made, SW_SHOWNOACTIVATE);
  return made;
}

static LONG width_of(HDC on, const wchar_t *text) {
  SIZE size = {0, 0};
  (void)GetTextExtentPoint32W(on, text, (int)wcslen(text), &size);
  return size.cx;
}

bool sign_show(struct view *v, const struct screen *at, const char *agent, bool portuguese) {
  POINT middle = {at->x + (LONG)at->width / 2, at->y + 1};
  UINT dpi = NORMAL_DPI;
  UINT same = NORMAL_DPI;
  wchar_t uses[60];
  sign_hide(v);
  (void)GetDpiForMonitor(MonitorFromPoint(middle, MONITOR_DEFAULTTONEAREST), MDT_EFFECTIVE_DPI, &dpi, &same);
  copy_words(agent, v->says, sizeof v->says / sizeof *v->says, AGENT_SHOWN);
  if (v->says[0] == 0) wcscpy(v->says, L"Koda");
  copy_words(words_uses(portuguese), uses, 60, 60);
  wcscat(wcscat(v->says, L" "), uses);
  v->who = wcslen(v->says);
  copy_words(words_stop(portuguese), v->stop_says, 16, 15);
  v->font = CreateFontW(-MulDiv(LETTERS, (int)dpi, NORMAL_DPI), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
                        DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY,
                        DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
  HDC screen = GetDC(NULL);
  if (v->font == NULL || screen == NULL) return false;
  HGDIOBJ before = SelectObject(screen, v->font);
  LONG gap = MulDiv(GAP, (int)dpi, NORMAL_DPI);
  LONG height = MulDiv(LETTERS, (int)dpi, NORMAL_DPI) + 2 * gap;
  LONG text = width_of(screen, v->says) + width_of(screen, L"MMMMMMMMMMMM") + 2 * gap;
  LONG stop = width_of(screen, v->stop_says) + 3 * gap;
  (void)SelectObject(screen, before);
  (void)ReleaseDC(NULL, screen);
  LONG left = at->x + ((LONG)at->width - text - stop) / 2;
  RECT one = {left, at->y, left + text, at->y + height};
  RECT two = {left + text, at->y, left + text + stop, at->y + height};
  v->words = window(v, L"KodaDeskSign", WS_EX_LAYERED | WS_EX_TRANSPARENT, &one);
  v->stop = window(v, L"KodaDeskStop", 0, &two);
  v->raised_at = now_ms();
  if (v->words == NULL || v->stop == NULL || !IsWindowVisible(v->stop)) {
    sign_hide(v);
    return false;
  }
  /* The keys that stop on the computer of the person stop here too. Another program can have them. */
  (void)RegisterHotKey(v->stop, STOP_KEYS, MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, 'S');
  (void)UpdateWindow(v->words);
  (void)UpdateWindow(v->stop);
  return true;
}

void sign_say(struct view *v, const char *action) {
  if (v->words == NULL) return;
  v->says[v->who] = 0;
  if (action != NULL) {
    wcscat(v->says, L": ");
    copy_words(action, v->says + v->who + 2, ACTION_SHOWN + 1, ACTION_SHOWN);
  }
  (void)InvalidateRect(v->words, NULL, FALSE);
  (void)UpdateWindow(v->words);
}

void sign_hide(struct view *v) {
  if (v->stop != NULL) (void)UnregisterHotKey(v->stop, STOP_KEYS);
  if (v->stop != NULL) (void)DestroyWindow(v->stop);
  if (v->words != NULL) (void)DestroyWindow(v->words);
  if (v->font != NULL) (void)DeleteObject(v->font);
  v->stop = v->words = NULL;
  v->font = NULL;
}

void sign_care(struct view *v) {
  if (v->stop == NULL || now_ms() - v->raised_at < RAISE_MS) return;
  v->raised_at = now_ms();
  UINT how = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS;
  (void)SetWindowPos(v->words, HWND_TOPMOST, 0, 0, 0, 0, how);
  (void)SetWindowPos(v->stop, HWND_TOPMOST, 0, 0, 0, 0, how);
}

bool sign_has(const struct view *v, int32_t x, int32_t y) {
  RECT at;
  return v->stop != NULL && GetWindowRect(v->stop, &at) && x >= at.left - 1 && y >= at.top - 1 && x <= at.right &&
         y <= at.bottom;
}
