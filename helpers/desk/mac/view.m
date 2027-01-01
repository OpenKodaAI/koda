#import "view.h"

#import <AppKit/AppKit.h>
#include <poll.h>
#include <string.h>

#include "../desk.h"

enum { LOOK_MS = 200, EVENTS_MAX = 100 };

static struct view *current;
static CFFileDescriptorRef ear;
static CFRunLoopSourceRef heard;

static bool says(CFDictionaryRef about, CFStringRef key) {
  CFTypeRef value = CFDictionaryGetValue(about, key);
  int number = 0;
  if (value == NULL) return false;
  if (CFGetTypeID(value) == CFBooleanGetTypeID()) return CFBooleanGetValue(value);
  return CFGetTypeID(value) == CFNumberGetTypeID() &&
         CFNumberGetValue(value, kCFNumberIntType, &number) && number != 0;
}

bool person_here(void) {
  /* A program outside of a graphical session gets nothing. */
  CFDictionaryRef now = CGSessionCopyCurrentDictionary();
  if (now == NULL) return false;
  /* The second name is in no header. Without it a locked screen would be a wallpaper with a clock. */
  bool here = says(now, kCGSessionOnConsoleKey) && !says(now, CFSTR("CGSSessionScreenIsLocked"));
  CFRelease(now);
  return here && !CGDisplayIsAsleep(CGMainDisplayID());
}

/* Ends the wait for the next event. */
static void wake(void) {
  NSEvent *one = [NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                    location:NSZeroPoint
                               modifierFlags:0
                                   timestamp:0
                                windowNumber:0
                                     context:nil
                                     subtype:0
                                       data1:0
                                       data2:0];
  if (one != nil) [NSApp postEvent:one atStart:NO];
}

void view_stop(void) {
  if (current != NULL) current->stop_pressed = true;
  wake();
}

static void peer_said(CFFileDescriptorRef from, CFOptionFlags kinds, void *info) {
  (void)from;
  (void)kinds;
  (void)info;
  wake();
}

static void screens_changed(CGDirectDisplayID display, CGDisplayChangeSummaryFlags what, void *info) {
  (void)display;
  (void)info;
  if ((what & kCGDisplayBeginConfigurationFlag) != 0 || current == NULL) return;
  current->displays_changed = true;
  wake();
}

bool view_open(struct view *v, int in) {
  static bool started;
  memset(v, 0, sizeof *v);
  /* Without a session at the screen AppKit ends the program. */
  if (!person_here()) return false;
  if (!started) {
    (void)[NSApplication sharedApplication];
    (void)[NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    [NSApp finishLaunching];
    started = true;
  }
  ear = CFFileDescriptorCreate(NULL, in, false, peer_said, NULL);
  heard = ear == NULL ? NULL : CFFileDescriptorCreateRunLoopSource(NULL, ear, 0);
  v->reachable = true;
  current = v;
  if (heard == NULL ||
      CGDisplayRegisterReconfigurationCallback(screens_changed, NULL) != kCGErrorSuccess) {
    view_close(v);
    return false;
  }
  CFRunLoopAddSource(CFRunLoopGetMain(), heard, kCFRunLoopCommonModes);
  return true;
}

void view_close(struct view *v) {
  if (current != v) return;
  sign_hide(v);
  (void)CGDisplayRemoveReconfigurationCallback(screens_changed, NULL);
  if (heard != NULL) CFRunLoopSourceInvalidate(heard);
  if (heard != NULL) CFRelease(heard);
  if (ear != NULL) CFFileDescriptorInvalidate(ear);
  if (ear != NULL) CFRelease(ear);
  heard = NULL;
  ear = NULL;
  current = NULL;
}

static void look_at_person(struct view *v) {
  if (now_ms() - v->looked_at < LOOK_MS) return;
  v->looked_at = now_ms();
  bool reachable = person_here();
  if (reachable != v->reachable) v->displays_changed = true;
  v->reachable = reachable;
}

static bool waiting(int fd) {
  struct pollfd one = {fd, POLLIN, 0};
  return poll(&one, 1, 0) != 0;
}

void view_wait(struct view *v, struct peer *p, int64_t ms, struct news *out) {
  @autoreleasepool {
    bool more = !waiting(p->in);
    NSDate *until = more ? [NSDate dateWithTimeIntervalSinceNow:(double)ms / 1000] : NSDate.distantPast;
    if (more) CFFileDescriptorEnableCallBacks(ear, kCFFileDescriptorReadCallBack);
    /* Not more than there can be at one time, so that nobody keeps this program from its peer. */
    for (int i = 0; i < EVENTS_MAX; i++) {
      NSEvent *one = [NSApp nextEventMatchingMask:NSEventMaskAny
                                        untilDate:until
                                           inMode:NSDefaultRunLoopMode
                                          dequeue:YES];
      if (one == nil) break;
      [NSApp sendEvent:one];
      until = NSDate.distantPast;
    }
  }
  out->peer = waiting(p->in);
  look_at_person(v);
  out->stop = v->stop_pressed;
  out->displays = v->displays_changed;
  v->stop_pressed = v->displays_changed = false;
}

const char *view_none(void) { return "no-person"; }
/* macOS ends the program when the person logs out. */
bool view_lost(const struct view *v) {
  (void)v;
  return false;
}
bool view_moves(const struct view *v) {
  (void)v;
  return true;
}
void view_watch(struct view *v) { v->displays_changed = false; }

const char *view_permission(struct view *v, bool screen) {
  (void)v;
  bool granted = screen ? CGPreflightScreenCaptureAccess() : AXIsProcessTrusted() != 0;
  return granted ? "granted" : "denied";
}

/* macOS asks once for each version of an app, so the settings open too. */
void view_ask(struct view *v, bool screen) {
  static NSString *const PANE = @"x-apple.systempreferences:com.apple.preference.security?Privacy_";
  (void)v;
  @autoreleasepool {
    if (screen) {
      (void)CGRequestScreenCaptureAccess();
    } else {
      NSDictionary *ask = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @YES};
      (void)AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)ask);
    }
    NSString *pane = [PANE stringByAppendingString:screen ? @"ScreenCapture" : @"Accessibility"];
    NSURL *url = [NSURL URLWithString:pane];
    if (url != nil) (void)[NSWorkspace.sharedWorkspace openURL:url];
  }
}
