#include "view.h"

#include <string.h>

#include "../desk.h"
#include "../names.h"

/*
 * What goes in: places in pixels of all screens, keys by their place on the keyboard, and the
 * characters of a text as they are, so that no layout has to have them.
 */

enum { EXTENDED = 0x100, SHIFT_STATE = 1, NOTCH = 120, FULL = 65536 };

/* The keys that have a second meaning on the number pad need to say that they are not on it. */
static const struct {
  uint32_t name;
  WORD key;
  WORD scan;
} KEYS[] = {
    {0xff08, VK_BACK, 0},
    {KEY_TAB, VK_TAB, 0},
    {KEY_ENTER, VK_RETURN, 0},
    {0xff1b, VK_ESCAPE, 0},
    {0xffff, VK_DELETE, EXTENDED | 0x53},
    {0xff50, VK_HOME, EXTENDED | 0x47},
    {0xff51, VK_LEFT, EXTENDED | 0x4b},
    {0xff52, VK_UP, EXTENDED | 0x48},
    {0xff53, VK_RIGHT, EXTENDED | 0x4d},
    {0xff54, VK_DOWN, EXTENDED | 0x50},
    {0xff55, VK_PRIOR, EXTENDED | 0x49},
    {0xff56, VK_NEXT, EXTENDED | 0x51},
    {0xff57, VK_END, EXTENDED | 0x4f},
    {0xff61, VK_SNAPSHOT, EXTENDED | 0x37},
    {0xff63, VK_INSERT, EXTENDED | 0x52},
    {0xff67, VK_APPS, EXTENDED | 0x5d},
    {0xffe5, VK_CAPITAL, 0},
    {KEY_SHIFT, VK_LSHIFT, 0},
    {0xffe3, VK_LCONTROL, 0},
    {0xffe9, VK_LMENU, 0},
    {0xffea, VK_RMENU, EXTENDED | 0x38},
    {0xffeb, VK_LWIN, EXTENDED | 0x5b},
};
static const WORD MODIFIERS[] = {VK_LSHIFT, VK_RSHIFT, VK_LCONTROL, VK_RCONTROL,
                                 VK_LMENU,  VK_RMENU,  VK_LWIN,     VK_RWIN};

bool view_pointer(struct view *v, int32_t *x, int32_t *y) {
  POINT at;
  (void)v;
  if (!GetCursorPos(&at)) return false;
  *x = at.x;
  *y = at.y;
  return true;
}

int64_t view_idle(struct view *v) {
  LASTINPUTINFO last = {sizeof last, 0};
  (void)v;
  return GetLastInputInfo(&last) ? (int64_t)(DWORD)(GetTickCount() - last.dwTime) : -1;
}

static void mouse(DWORD flags, LONG x, LONG y, LONG data) {
  INPUT one = {.type = INPUT_MOUSE};
  one.mi.dx = x;
  one.mi.dy = y;
  one.mi.mouseData = (DWORD)data;
  one.mi.dwFlags = flags;
  (void)SendInput(1, &one, sizeof one);
}

/* Windows counts the width of all screens as 65536 and rounds down, so this rounds up. */
static LONG share(int32_t at, int start, int size) {
  int64_t from = (int64_t)at - start;
  return size <= 0 ? 0 : (LONG)((from * FULL + size - 1) / size);
}

void view_move(struct view *v, int32_t x, int32_t y) {
  int left = GetSystemMetrics(SM_XVIRTUALSCREEN);
  int top = GetSystemMetrics(SM_YVIRTUALSCREEN);
  int width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
  int height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
  (void)v;
  mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, share(x, left, width),
        share(y, top, height), 0);
}

/* A person who works with the left hand has the first button on the right. */
static unsigned real(unsigned button) {
  return GetSystemMetrics(SM_SWAPBUTTON) != 0 && button != 2 ? 4 - button : button;
}

void view_button(struct view *v, unsigned button, bool down, unsigned count) {
  static const DWORD DOWN[] = {0, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_RIGHTDOWN};
  static const DWORD UP[] = {0, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTUP};
  (void)count;
  if (button < 1 || button > BUTTONS_KNOWN) return;
  mouse((down ? DOWN : UP)[real(button)], 0, 0, 0);
  v->pressed[button] = down;
}

void view_notch(struct view *v, bool across, bool forward) {
  (void)v;
  /* Away from the person is up, and up has the larger number. */
  mouse(across ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL, 0, 0, across == forward ? NOTCH : -NOTCH);
}

/* The keyboard of whoever gets the keys. */
static HKL layout(void) {
  return GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), NULL));
}

static uint32_t place_of(WORD key, WORD scan) {
  if (scan == 0) scan = (WORD)(MapVirtualKeyExW(key, MAPVK_VK_TO_VSC, layout()) & 0xff);
  return (uint32_t)key << 16 | scan;
}

bool view_key(struct view *v, const char *name, struct press *out) {
  uint32_t what = key_named(name);
  (void)v;
  *out = (struct press){0, false};
  if (what == 0) return false;
  if (what >= KEY_F1 && what < KEY_F1 + 24) {
    out->key = place_of((WORD)(VK_F1 + (what - KEY_F1)), 0);
    return true;
  }
  for (size_t i = 0; i < sizeof KEYS / sizeof *KEYS; i++)
    if (KEYS[i].name == what) {
      out->key = place_of(KEYS[i].key, KEYS[i].scan);
      return true;
    }
  if (what > '~') return false;
  SHORT found = VkKeyScanExW((WCHAR)what, layout());
  if (found != -1 && (found >> 8 & ~SHIFT_STATE) == 0) {
    out->key = place_of((WORD)(found & 0xff), 0);
    out->shift = (found >> 8 & SHIFT_STATE) != 0;
    return true;
  }
  /* A layout of other letters has the shortcuts on the same keys. */
  bool letter = what >= 'a' && what <= 'z';
  if (!letter && !(what >= '0' && what <= '9')) return false;
  out->key = place_of((WORD)(letter ? what - 32 : what), 0);
  return true;
}

static void remember(struct view *v, uint32_t key, bool down) {
  size_t free_one = HELD_MAX;
  for (size_t i = 0; i < HELD_MAX; i++) {
    if (v->held[i] == key) v->held[i] = 0;
    if (v->held[i] == 0) free_one = i;
  }
  if (down && free_one < HELD_MAX) v->held[free_one] = key;
}

void view_press(struct view *v, uint32_t key, bool down) {
  INPUT one = {.type = INPUT_KEYBOARD};
  WORD scan = (WORD)(key & 0xff);
  /* Windows reads the place alone when there is one. Wine needs both. */
  one.ki.wVk = (WORD)(key >> 16);
  one.ki.wScan = scan;
  one.ki.dwFlags = (scan == 0 ? 0u : KEYEVENTF_SCANCODE) | ((key & EXTENDED) != 0 ? KEYEVENTF_EXTENDEDKEY : 0u) |
                   (down ? 0u : KEYEVENTF_KEYUP);
  (void)SendInput(1, &one, sizeof one);
  remember(v, key, down);
}

static void unit(WORD code) {
  INPUT both[2];
  memset(both, 0, sizeof both);
  both[0].type = both[1].type = INPUT_KEYBOARD;
  both[0].ki.wScan = both[1].ki.wScan = code;
  both[0].ki.dwFlags = KEYEVENTF_UNICODE;
  both[1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
  (void)SendInput(2, both, sizeof *both);
}

enum outcome view_character(struct desk *d, uint32_t point) {
  if (point == '\n' || point == '\t') {
    uint32_t key = place_of(point == '\n' ? VK_RETURN : VK_TAB, 0);
    view_press(d->view, key, true);
    view_press(d->view, key, false);
  } else if (point < 0x10000) {
    unit((WORD)point);
  } else {
    unit((WORD)(0xd800 + ((point - 0x10000) >> 10)));
    unit((WORD)(0xdc00 + ((point - 0x10000) & 0x3ff)));
  }
  return DONE;
}

static bool holds(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

/* Only what holds goes up: an Alt that nobody pressed opens a menu when it goes up. */
void view_release(struct view *v) {
  static const int REAL[] = {0, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON};
  for (unsigned button = 1; button <= BUTTONS_KNOWN; button++)
    if (v->pressed[button] || holds(REAL[real(button)])) view_button(v, button, false, 1);
  for (size_t i = 0; i < HELD_MAX; i++)
    if (v->held[i] != 0) view_press(v, v->held[i], false);
  for (size_t i = 0; i < sizeof MODIFIERS / sizeof *MODIFIERS; i++) {
    bool second = MODIFIERS[i] == VK_RCONTROL || MODIFIERS[i] == VK_RMENU || MODIFIERS[i] == VK_LWIN ||
                  MODIFIERS[i] == VK_RWIN;
    if (holds(MODIFIERS[i])) view_press(v, place_of(MODIFIERS[i], 0) | (second ? EXTENDED : 0u), false);
  }
}
