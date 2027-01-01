#import "view.h"

#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

#include "../words.h"

/*
 * What the person at the screen sees while an agent uses it: who and what, and a Stop. It is below
 * the menu bar, where no camera hides it. No picture of this program shows it, and every click but
 * one on the Stop goes through it.
 */

static const CGFloat GAP = 10;
static const CGFloat LETTERS = 13;
enum { STOP_KEYS = 1 };

@interface KodaLabel : NSView
@property(nonatomic, copy) NSString *text;
@property(nonatomic, strong) NSColor *behind;
@property(nonatomic) BOOL stops;
@end

static NSDictionary<NSAttributedStringKey, id> *look(void) {
  return @{
    NSFontAttributeName : [NSFont systemFontOfSize:LETTERS weight:NSFontWeightSemibold],
    NSForegroundColorAttributeName : NSColor.whiteColor,
  };
}

@implementation KodaLabel
- (void)drawRect:(NSRect)area {
  (void)area;
  [self.behind setFill];
  NSRectFill(self.bounds);
  NSSize size = [self.text sizeWithAttributes:look()];
  NSPoint at = NSMakePoint((NSWidth(self.bounds) - size.width) / 2, (NSHeight(self.bounds) - size.height) / 2);
  [self.text drawAtPoint:at withAttributes:look()];
}
/* A click on it leaves the window of the person where it is. */
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
  (void)event;
  return YES;
}
- (void)mouseDown:(NSEvent *)event {
  (void)event;
  if (self.stops) view_stop();
}
@end

static NSPanel *words;
static NSPanel *stop;
static NSString *who;
static id<NSObject> awake;
static EventHotKeyRef keys;

static NSString *short_text(const char *from, NSUInteger shown) {
  NSString *text = from == NULL ? nil : [NSString stringWithUTF8String:from];
  if (text == nil) return @"";
  text = [[text componentsSeparatedByCharactersInSet:NSCharacterSet.controlCharacterSet]
      componentsJoinedByString:@" "];
  if (text.length <= shown) return text;
  /* Not half of a character. */
  NSUInteger end = [text rangeOfComposedCharacterSequenceAtIndex:shown].location;
  return [text substringToIndex:end];
}

static NSPanel *panel(NSRect at, NSString *text, NSColor *behind, BOOL stops) {
  NSPanel *made = [[NSPanel alloc] initWithContentRect:at
                                             styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                               backing:NSBackingStoreBuffered
                                                 defer:NO];
  KodaLabel *label = [[KodaLabel alloc] initWithFrame:NSMakeRect(0, 0, NSWidth(at), NSHeight(at))];
  label.text = text;
  label.behind = behind;
  label.stops = stops;
  made.contentView = label;
  made.releasedWhenClosed = NO;
  made.hidesOnDeactivate = NO;
  made.level = NSScreenSaverWindowLevel;
  made.ignoresMouseEvents = !stops;
  made.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary |
                            NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
  /* ScreenCaptureKit leaves the whole program out by itself. This is for every other picture. */
  made.sharingType = NSWindowSharingNone;
  [made orderFrontRegardless];
  return made;
}

static NSScreen *screen_named(const char *name) {
  unsigned long number = strtoul(name, NULL, 10);
  for (NSScreen *one in NSScreen.screens) {
    NSNumber *own = one.deviceDescription[@"NSScreenNumber"];
    if (own.unsignedLongValue == number) return one;
  }
  return nil;
}

static OSStatus keys_pressed(EventHandlerCallRef next, EventRef event, void *info) {
  (void)next;
  (void)event;
  (void)info;
  view_stop();
  return noErr;
}

/* The keys that stop on the computer of the person stop here too. Another program can have them. */
static void take_keys(void) {
  static bool heard;
  EventTypeSpec what = {kEventClassKeyboard, kEventHotKeyPressed};
  EventHotKeyID one = {0x4b6f6461, STOP_KEYS};
  if (!heard)
    heard = InstallEventHandler(GetApplicationEventTarget(), keys_pressed, 1, &what, NULL, NULL) == noErr;
  if (RegisterEventHotKey(kVK_ANSI_K, controlKey | optionKey | cmdKey, one, GetApplicationEventTarget(), 0,
                          &keys) != noErr)
    keys = NULL;
}

bool sign_show(struct view *v, const struct screen *at, const char *agent, bool portuguese) {
  sign_hide(v);
  @autoreleasepool {
    NSScreen *on = screen_named(at->name);
    if (on == nil) return false;
    NSString *name = short_text(agent, AGENT_SHOWN);
    who = [NSString stringWithFormat:@"%@ %s", name.length > 0 ? name : @"Koda", words_uses(portuguese)];
    NSString *end = [NSString stringWithUTF8String:words_stop(portuguese)];
    CGFloat height = ceil([who sizeWithAttributes:look()].height) + GAP;
    CGFloat text = ceil([who sizeWithAttributes:look()].width +
                        [@"MMMMMMMMMMMM" sizeWithAttributes:look()].width) + 2 * GAP;
    CGFloat button = ceil([end sizeWithAttributes:look()].width) + 3 * GAP;
    CGFloat left = NSMidX(on.frame) - floor((text + button) / 2);
    CGFloat low = NSMaxY(on.visibleFrame) - height;
    words = panel(NSMakeRect(left, low, text, height), who, [NSColor colorWithWhite:0.12 alpha:1], NO);
    stop = panel(NSMakeRect(left + text, low, button, height), end,
                 [NSColor colorWithSRGBRed:0.78 green:0.16 blue:0.16 alpha:1], YES);
    if (words == nil || stop == nil || !stop.visible) {
      sign_hide(v);
      return false;
    }
    take_keys();
    /* For macOS the input of a program is no reason to keep the screen on. */
    awake = [NSProcessInfo.processInfo
        beginActivityWithOptions:NSActivityIdleDisplaySleepDisabled | NSActivityUserInitiatedAllowingIdleSystemSleep
                          reason:@"Koda"];
  }
  return true;
}

void sign_say(struct view *v, const char *action) {
  (void)v;
  if (words == nil) return;
  @autoreleasepool {
    KodaLabel *label = (KodaLabel *)words.contentView;
    NSString *does = short_text(action, ACTION_SHOWN);
    label.text = does.length > 0 ? [NSString stringWithFormat:@"%@: %@", who, does] : who;
    label.needsDisplay = YES;
    [label displayIfNeeded];
  }
}

void sign_hide(struct view *v) {
  (void)v;
  @autoreleasepool {
    if (keys != NULL) (void)UnregisterEventHotKey(keys);
    keys = NULL;
    if (awake != nil) [NSProcessInfo.processInfo endActivity:awake];
    awake = nil;
    [words close];
    [stop close];
    words = stop = nil;
  }
}

/* AppKit counts up from the lower edge of the first screen, and the pointer down from its upper one. */
bool sign_has(const struct view *v, int32_t x, int32_t y) {
  (void)v;
  if (stop == nil || NSScreen.screens.count == 0) return false;
  NSRect at = NSInsetRect(stop.frame, -1, -1);
  CGFloat top = NSHeight(NSScreen.screens[0].frame);
  return NSPointInRect(NSMakePoint(x, top - y), at);
}
