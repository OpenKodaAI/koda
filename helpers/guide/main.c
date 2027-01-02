// What the guide for the permissions of macOS has to see (docs/spec/16-permissions.md §5), as an
// addon of main. It answers two questions and changes nothing:
//
//   settings()  where the window of System Settings is, so that the guide can stand beside it
//   screen()    whether macOS lets this process see the screen
//
// The list of windows gives the bounds and the process of each one without a permission. Names need
// Screen Recording, so no name is read: the program of the process says whether it is the settings.
// Nothing about another window leaves this file.
#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <libproc.h>
#include <node_api.h>
#include <stdbool.h>
#include <string.h>

// A window smaller than this is a tool tip or a popover of the settings.
#define SMALLEST 200.0

static const char *const SETTINGS[] = {
    "/System/Applications/System Settings.app/Contents/MacOS/System Settings",
    // macOS 12.
    "/System/Applications/System Preferences.app/Contents/MacOS/System Preferences",
};

typedef struct {
  bool open;
  bool shown;
  CGRect box;
} Seen;

static bool is_settings(int pid) {
  char path[PROC_PIDPATHINFO_MAXSIZE];
  const int length = proc_pidpath(pid, path, sizeof path);
  if (length <= 0) return false;
  for (size_t at = 0; at < sizeof SETTINGS / sizeof SETTINGS[0]; at++)
    if (strlen(SETTINGS[at]) == (size_t)length && memcmp(path, SETTINGS[at], (size_t)length) == 0)
      return true;
  return false;
}

static bool number(CFDictionaryRef window, CFStringRef key, int *value) {
  CFNumberRef found = NULL;
  return CFDictionaryGetValueIfPresent(window, key, (const void **)&found) &&
         CFGetTypeID(found) == CFNumberGetTypeID() &&
         CFNumberGetValue(found, kCFNumberIntType, value);
}

static bool on_screen(CFDictionaryRef window) {
  CFBooleanRef found = NULL;
  return CFDictionaryGetValueIfPresent(window, kCGWindowIsOnscreen, (const void **)&found) &&
         CFGetTypeID(found) == CFBooleanGetTypeID() && CFBooleanGetValue(found);
}

static bool box_of(CFDictionaryRef window, CGRect *box) {
  CFDictionaryRef found = NULL;
  return CFDictionaryGetValueIfPresent(window, kCGWindowBounds, (const void **)&found) &&
         CFGetTypeID(found) == CFDictionaryGetTypeID() &&
         CGRectMakeWithDictionaryRepresentation(found, box) && box->size.width >= SMALLEST &&
         box->size.height >= SMALLEST;
}

// The largest window of the settings that is on the screen. One that is minimised or on another
// desktop is open and not shown.
static Seen look(void) {
  Seen seen = {false, false, CGRectNull};
  const CGWindowListOption all = kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements;
  CFArrayRef windows = CGWindowListCopyWindowInfo(all, kCGNullWindowID);
  if (!windows) return seen;
  // Windows of one program stand together, so most of them need no second question.
  int last = -1;
  bool mine = false;
  const CFIndex count = CFArrayGetCount(windows);
  for (CFIndex at = 0; at < count; at++) {
    CFDictionaryRef window = (CFDictionaryRef)CFArrayGetValueAtIndex(windows, at);
    int pid = 0;
    int layer = 0;
    if (!number(window, kCGWindowOwnerPID, &pid) || !number(window, kCGWindowLayer, &layer))
      continue;
    if (layer != 0) continue;
    if (pid != last) {
      last = pid;
      mine = is_settings(pid);
    }
    CGRect box;
    if (!mine || !box_of(window, &box)) continue;
    seen.open = true;
    if (!on_screen(window)) continue;
    const double area = box.size.width * box.size.height;
    if (seen.shown && area <= seen.box.size.width * seen.box.size.height) continue;
    seen.shown = true;
    seen.box = box;
  }
  CFRelease(windows);
  return seen;
}

static bool set_number(napi_env env, napi_value object, const char *name, double value) {
  napi_value made = NULL;
  return napi_create_double(env, value, &made) == napi_ok &&
         napi_set_named_property(env, object, name, made) == napi_ok;
}

static napi_value refuse(napi_env env) {
  napi_throw_error(env, "memory", "no memory");
  return NULL;
}

static napi_value do_settings(napi_env env, napi_callback_info info) {
  (void)info;
  const Seen seen = look();
  napi_value answer = NULL;
  napi_value open = NULL;
  napi_value box = NULL;
  if (napi_create_object(env, &answer) != napi_ok ||
      napi_get_boolean(env, seen.open, &open) != napi_ok ||
      napi_set_named_property(env, answer, "open", open) != napi_ok)
    return refuse(env);
  if (seen.shown) {
    if (napi_create_object(env, &box) != napi_ok || !set_number(env, box, "x", seen.box.origin.x) ||
        !set_number(env, box, "y", seen.box.origin.y) ||
        !set_number(env, box, "width", seen.box.size.width) ||
        !set_number(env, box, "height", seen.box.size.height))
      return refuse(env);
  } else if (napi_get_null(env, &box) != napi_ok) {
    return refuse(env);
  }
  if (napi_set_named_property(env, answer, "box", box) != napi_ok) return refuse(env);
  return answer;
}

static napi_value do_screen(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value answer = NULL;
  if (napi_get_boolean(env, CGPreflightScreenCaptureAccess(), &answer) != napi_ok)
    return refuse(env);
  return answer;
}

NAPI_MODULE_INIT() {
  const napi_property_descriptor calls[] = {
      {"settings", NULL, do_settings, NULL, NULL, NULL, napi_enumerable, NULL},
      {"screen", NULL, do_screen, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  if (napi_define_properties(env, exports, sizeof calls / sizeof calls[0], calls) != napi_ok)
    return refuse(env);
  return exports;
}
