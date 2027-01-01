#import "view.h"

#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#include <math.h>

#include "../desk.h"
#include "../names.h"

/* `robotjs` scrolls as far for one notch on the computer of the person (R4540). */
enum { NOTCH = 120, CODES = 128, SETTLE_MS = 5 };
/* A key code can be 0. */
enum { KNOWN = 0x100 };

static const struct {
  uint32_t name;
  uint16_t code;
  uint64_t flag;
} KEYS[] = {
    {KEY_SHIFT, kVK_Shift, kCGEventFlagMaskShift},
    {0xffe3, kVK_Control, kCGEventFlagMaskControl},
    {0xffe9, kVK_Option, kCGEventFlagMaskAlternate},
    {0xffea, kVK_RightOption, kCGEventFlagMaskAlternate},
    {0xffeb, kVK_Command, kCGEventFlagMaskCommand},
    {KEY_TAB, kVK_Tab, 0},
    {KEY_ENTER, kVK_Return, 0},
    {0xff08, kVK_Delete, 0},
    {0xff1b, kVK_Escape, 0},
    {0xffe5, kVK_CapsLock, 0},
    {' ', kVK_Space, 0},
    {0xffff, kVK_ForwardDelete, 0},
    {0xff50, kVK_Home, 0},
    {0xff51, kVK_LeftArrow, 0},
    {0xff52, kVK_UpArrow, 0},
    {0xff53, kVK_RightArrow, 0},
    {0xff54, kVK_DownArrow, 0},
    {0xff55, kVK_PageUp, 0},
    {0xff56, kVK_PageDown, 0},
    {0xff57, kVK_End, 0},
    {0xff63, kVK_Help, 0},
};
static const uint16_t FUNCTIONS[] = {
    kVK_F1,  kVK_F2,  kVK_F3,  kVK_F4,  kVK_F5,  kVK_F6,  kVK_F7,  kVK_F8,  kVK_F9,  kVK_F10,
    kVK_F11, kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20};
enum { FUNCTIONS_KNOWN = sizeof FUNCTIONS / sizeof *FUNCTIONS };

static CGEventSourceRef source(void) {
  static CGEventSourceRef one;
  if (one == NULL) {
    one = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
    /* macOS would drop what the person does for a quarter of a second after each event. */
    if (one != NULL) CGEventSourceSetLocalEventsSuppressionInterval(one, 0);
  }
  return one;
}

/* A key that the person holds changes nothing about what goes in. */
static void post(CGEventRef event, uint64_t flags) {
  if (event == NULL) return;
  CGEventSetFlags(event, flags);
  CGEventPost(kCGHIDEventTap, event);
  CFRelease(event);
}

static bool pointer(CGPoint *at) {
  CGEventRef now = CGEventCreate(NULL);
  if (now == NULL) return false;
  *at = CGEventGetLocation(now);
  CFRelease(now);
  return true;
}

bool view_pointer(struct view *v, int32_t *x, int32_t *y) {
  CGPoint at;
  (void)v;
  if (!pointer(&at)) return false;
  *x = (int32_t)lround(at.x);
  *y = (int32_t)lround(at.y);
  return true;
}

/* macOS drops the input of a program that nobody allowed, and says nothing. */
enum outcome view_target(struct view *v, bool at_keys, int32_t x, int32_t y) {
  (void)v;
  (void)at_keys;
  (void)x;
  (void)y;
  return person_here() && AXIsProcessTrusted() ? DONE : FAILED;
}

static const CGMouseButton REAL[] = {kCGMouseButtonLeft, kCGMouseButtonLeft, kCGMouseButtonCenter,
                                     kCGMouseButtonRight};

/* A move with a button down is an event of its own. */
void view_move(struct view *v, int32_t x, int32_t y) {
  static const CGEventType KIND[] = {kCGEventMouseMoved, kCGEventLeftMouseDragged,
                                     kCGEventOtherMouseDragged, kCGEventRightMouseDragged};
  unsigned held = v->pressed[1] ? 1 : v->pressed[3] ? 3 : v->pressed[2] ? 2 : 0;
  post(CGEventCreateMouseEvent(source(), KIND[held], CGPointMake(x, y), REAL[held]), v->flags);
}

void view_button(struct view *v, unsigned button, bool down, unsigned count) {
  static const CGEventType DOWN[] = {0, kCGEventLeftMouseDown, kCGEventOtherMouseDown,
                                     kCGEventRightMouseDown};
  static const CGEventType UP[] = {0, kCGEventLeftMouseUp, kCGEventOtherMouseUp, kCGEventRightMouseUp};
  CGPoint at;
  if (button < 1 || button > BUTTONS_KNOWN || !pointer(&at)) return;
  CGEventRef event = CGEventCreateMouseEvent(source(), (down ? DOWN : UP)[button], at, REAL[button]);
  /* A program reads here, and nowhere else, that it is a double click. */
  if (event != NULL) CGEventSetIntegerValueField(event, kCGMouseEventClickState, (int64_t)count);
  post(event, v->flags);
  v->pressed[button] = down;
}

void view_notch(struct view *v, bool across, bool forward) {
  int32_t by = forward ? -NOTCH : NOTCH;
  post(CGEventCreateScrollWheelEvent(source(), kCGScrollEventUnitPixel, 2, across ? 0 : by, across ? by : 0),
       v->flags);
}

/* The key that makes a character with this layout, alone or with Shift. */
static bool on_layout(TISInputSourceRef from, UniChar wanted, struct press *out) {
  CFDataRef data = from == NULL ? NULL : TISGetInputSourceProperty(from, kTISPropertyUnicodeKeyLayoutData);
  const UCKeyboardLayout *layout =
      data == NULL ? NULL : (const UCKeyboardLayout *)(const void *)CFDataGetBytePtr(data);
  for (uint32_t shift = 0; layout != NULL && shift < 2; shift++)
    for (uint16_t code = 0; code < CODES; code++) {
      UInt32 dead = 0;
      UniChar made[4];
      UniCharCount len = 0;
      /* The keys of the number pad are others for a program. */
      if (code >= kVK_ANSI_KeypadDecimal && code <= kVK_ANSI_Keypad9) continue;
      if (UCKeyTranslate(layout, code, kUCKeyActionDown, shift != 0 ? shiftKey >> 8 : 0, LMGetKbdType(),
                         kUCKeyTranslateNoDeadKeysMask, &dead, 4, &len, made) == noErr &&
          len == 1 && made[0] == wanted) {
        *out = (struct press){(uint32_t)code | KNOWN, shift != 0};
        return true;
      }
    }
  return false;
}

static bool character_key(UniChar wanted, struct press *out) {
  TISInputSourceRef now = TISCopyCurrentKeyboardLayoutInputSource();
  /* A keyboard of other letters has its shortcuts where this one has them. */
  TISInputSourceRef ascii = TISCopyCurrentASCIICapableKeyboardLayoutInputSource();
  bool found = on_layout(now, wanted, out) || on_layout(ascii, wanted, out);
  if (now != NULL) CFRelease(now);
  if (ascii != NULL) CFRelease(ascii);
  return found;
}

bool view_key(struct view *v, const char *name, struct press *out) {
  uint32_t what = key_named(name);
  (void)v;
  *out = (struct press){0, false};
  if (what == 0) return false;
  if (what >= KEY_F1 && what < KEY_F1 + 24) {
    if (what - KEY_F1 >= FUNCTIONS_KNOWN) return false;
    out->key = FUNCTIONS[what - KEY_F1] | KNOWN;
    return true;
  }
  for (size_t i = 0; i < sizeof KEYS / sizeof *KEYS; i++)
    if (KEYS[i].name == what) {
      out->key = KEYS[i].code | KNOWN;
      return true;
    }
  return what <= '~' && character_key((UniChar)what, out);
}

/* What a real keyboard says about these keys. Control and an arrow change the space only with it. */
static uint64_t also(uint16_t code) {
  if (code >= kVK_LeftArrow && code <= kVK_UpArrow)
    return kCGEventFlagMaskSecondaryFn | kCGEventFlagMaskNumericPad;
  bool far = code == kVK_Home || code == kVK_End || code == kVK_PageUp || code == kVK_PageDown ||
             code == kVK_ForwardDelete || code == kVK_Help;
  for (size_t i = 0; i < FUNCTIONS_KNOWN; i++) far = far || FUNCTIONS[i] == code;
  return far ? kCGEventFlagMaskSecondaryFn : 0;
}

void view_press(struct view *v, uint32_t key, bool down) {
  uint16_t code = (uint16_t)(key & 0xff);
  for (size_t i = 0; i < sizeof KEYS / sizeof *KEYS; i++)
    if (KEYS[i].code == code && KEYS[i].flag != 0) {
      if (down) v->flags |= KEYS[i].flag;
      else v->flags &= ~KEYS[i].flag;
    }
  post(CGEventCreateKeyboardEvent(source(), code, down), v->flags | also(code));
}

enum outcome view_character(struct desk *d, uint32_t point) {
  UniChar units[2] = {(UniChar)point, 0};
  UniCharCount count = 1;
  uint16_t code = point == '\n' ? kVK_Return : point == '\t' ? kVK_Tab : 0;
  if (point >= 0x10000) {
    units[0] = (UniChar)(0xd800 + ((point - 0x10000) >> 10));
    units[1] = (UniChar)(0xdc00 + ((point - 0x10000) & 0x3ff));
    count = 2;
  }
  for (int down = 1; down >= 0; down--) {
    CGEventRef event = CGEventCreateKeyboardEvent(source(), code, down != 0);
    if (event != NULL && code == 0) CGEventKeyboardSetUnicodeString(event, count, units);
    post(event, 0);
  }
  /* A program that is slow to draw loses characters that come together. */
  (void)desk_wait(d, SETTLE_MS);
  return DONE;
}

void view_release(struct view *v) {
  static const CGEventSourceStateID NOW = kCGEventSourceStateCombinedSessionState;
  for (unsigned button = 1; button <= BUTTONS_KNOWN; button++)
    if (v->pressed[button] || CGEventSourceButtonState(NOW, REAL[button])) view_button(v, button, false, 1);
  v->flags = 0;
  for (uint16_t code = 0; code < CODES; code++)
    if (code != kVK_CapsLock && CGEventSourceKeyState(NOW, code)) view_press(v, code | KNOWN, false);
}

int64_t view_idle(struct view *v) {
  double seconds = CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState, kCGAnyInputEventType);
  (void)v;
  return seconds >= 0 && seconds < 1e9 ? (int64_t)(seconds * 1000) : -1;
}
