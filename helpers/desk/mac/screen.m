#import "view.h"

#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../qoi.h"

/*
 * The screens in points, as the pointer counts them. From macOS 14 on a picture comes from
 * ScreenCaptureKit, which leaves the sign of this program out. macOS 15 took the older call away.
 */

enum { SHOT_SECONDS = 8 };

static uint32_t scale_of(CGDirectDisplayID display) {
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
  size_t points = mode == NULL ? 0 : CGDisplayModeGetWidth(mode);
  size_t pixels = mode == NULL ? 0 : CGDisplayModeGetPixelWidth(mode);
  if (mode != NULL) CGDisplayModeRelease(mode);
  return points == 0 || pixels == 0 ? 100 : (uint32_t)(pixels * 100 / points);
}

size_t view_screens(struct view *v, struct screen out[SCREENS_MAX]) {
  CGDirectDisplayID all[SCREENS_MAX];
  uint32_t count = 0;
  size_t used = 0;
  (void)v;
  if (!person_here() || CGGetActiveDisplayList(SCREENS_MAX, all, &count) != kCGErrorSuccess) return 0;
  for (uint32_t i = 0; i < count; i++) {
    CGRect at = CGDisplayBounds(all[i]);
    if (CGDisplayMirrorsDisplay(all[i]) != kCGNullDirectDisplay || CGRectIsEmpty(at)) continue;
    struct screen *s = &out[used++];
    memset(s, 0, sizeof *s);
    s->x = (int32_t)at.origin.x;
    s->y = (int32_t)at.origin.y;
    s->width = (uint32_t)at.size.width;
    s->height = (uint32_t)at.size.height;
    s->scale_percent = scale_of(all[i]);
    s->primary = CGDisplayIsMain(all[i]) != 0;
    (void)snprintf(s->name, sizeof s->name, "%u", (unsigned)all[i]);
  }
  return used;
}

static bool over(dispatch_semaphore_t done) {
  return dispatch_semaphore_wait(
             done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)SHOT_SECONDS * (int64_t)NSEC_PER_SEC)) == 0;
}

API_AVAILABLE(macos(14.0))
static CGImageRef shot_by_kit(CGDirectDisplayID display, size_t width, size_t height) {
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  __block SCShareableContent *all = nil;
  __block CGImageRef shot = NULL;
  [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *found, NSError *error) {
    (void)error;
    all = found;
    dispatch_semaphore_signal(done);
  }];
  if (!over(done) || all == nil) return NULL;
  SCDisplay *of = nil;
  for (SCDisplay *one in all.displays)
    if (one.displayID == display) of = one;
  NSMutableArray<SCRunningApplication *> *own = [NSMutableArray array];
  for (SCRunningApplication *one in all.applications)
    if (one.processID == getpid()) [own addObject:one];
  if (of == nil) return NULL;
  SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:of
                                               excludingApplications:own
                                                    exceptingWindows:@[]];
  SCStreamConfiguration *how = [[SCStreamConfiguration alloc] init];
  how.width = width;
  how.height = height;
  how.showsCursor = NO;
  how.colorSpaceName = kCGColorSpaceSRGB;
  [SCScreenshotManager captureImageWithFilter:filter
                                configuration:how
                            completionHandler:^(CGImageRef image, NSError *error) {
                              (void)error;
                              if (image != NULL) shot = CGImageRetain(image);
                              dispatch_semaphore_signal(done);
                            }];
  return over(done) ? shot : NULL;
}

static CGImageRef shot_of(CGDirectDisplayID display, size_t width, size_t height) {
  if (@available(macOS 14.0, *)) return shot_by_kit(display, width, height);
  return CGDisplayCreateImage(display);
}

/* The bytes in the order that `qoi_write` wants, whatever the screen has. */
static bool draw(CGImageRef shot, size_t width, size_t height, struct bytes *file) {
  unsigned char *pixels = calloc(width * height, 4);
  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  uint32_t order = (uint32_t)kCGImageAlphaNoneSkipFirst | (uint32_t)kCGBitmapByteOrder32Little;
  CGContextRef on = pixels == NULL || space == NULL
                        ? NULL
                        : CGBitmapContextCreate(pixels, width, height, 8, width * 4, space, order);
  if (on != NULL) CGContextDrawImage(on, CGRectMake(0, 0, (double)width, (double)height), shot);
  bool good = on != NULL && qoi_write(pixels, (uint32_t)width, (uint32_t)height, file);
  if (on != NULL) CGContextRelease(on);
  if (space != NULL) CGColorSpaceRelease(space);
  free(pixels);
  return good;
}

enum outcome view_picture(struct view *v, const struct screen *of, struct bytes *file) {
  size_t width = (size_t)of->width * of->scale_percent / 100;
  size_t height = (size_t)of->height * of->scale_percent / 100;
  (void)v;
  /* Without the permission macOS gives a wallpaper without windows, or asks the person each time. */
  if (!person_here() || !CGPreflightScreenCaptureAccess()) return FAILED;
  @autoreleasepool {
    CGImageRef shot = shot_of((CGDirectDisplayID)strtoul(of->name, NULL, 10), width, height);
    /* It was locked meanwhile. */
    bool good = shot != NULL && person_here() && draw(shot, width, height, file);
    if (shot != NULL) CGImageRelease(shot);
    return good ? DONE : FAILED;
  }
}
