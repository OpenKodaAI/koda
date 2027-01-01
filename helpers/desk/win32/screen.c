#include "view.h"

#include <stdio.h>
#include <string.h>

#include "../qoi.h"

/*
 * The screens in pixels, because the program knows the density of each one. A picture is made with
 * GDI. Desktop duplication (DXGI) is made for a film: it needs a graphics driver, it gives nothing
 * while nothing changes, and a virtual computer or a remote session can have none (R5383).
 */

struct found {
  struct screen *out;
  size_t count;
};

static BOOL CALLBACK add(HMONITOR monitor, HDC ignored, LPRECT r, LPARAM into) {
  struct found *all = (struct found *)into;
  MONITORINFOEXW info;
  (void)ignored;
  (void)r;
  memset(&info, 0, sizeof info);
  info.cbSize = sizeof info;
  if (all->count == SCREENS_MAX) return FALSE;
  if (!GetMonitorInfoW(monitor, (MONITORINFO *)&info)) return TRUE;
  const RECT *at = &info.rcMonitor;
  if (at->right <= at->left || at->bottom <= at->top) return TRUE;
  struct screen *s = &all->out[all->count];
  memset(s, 0, sizeof *s);
  s->x = at->left;
  s->y = at->top;
  s->width = (uint32_t)(at->right - at->left);
  s->height = (uint32_t)(at->bottom - at->top);
  s->scale_percent = 100;
  s->primary = (info.dwFlags & MONITORINFOF_PRIMARY) != 0;
  /* `\\.\DISPLAY1` */
  size_t len = 0;
  for (const wchar_t *c = info.szDevice; *c != 0 && len + 1 < sizeof s->name; c++)
    if ((*c >= L'0' && *c <= L'9') || (*c >= L'A' && *c <= L'Z') || (*c >= L'a' && *c <= L'z'))
      s->name[len++] = (char)*c;
  if (len == 0) (void)snprintf(s->name, sizeof s->name, "screen%u", (unsigned)all->count + 1);
  all->count++;
  return TRUE;
}

size_t view_screens(struct view *v, struct screen out[SCREENS_MAX]) {
  struct found all = {out, 0};
  if (v->lost || presence_here() != PRESENT) return 0;
  (void)EnumDisplayMonitors(NULL, NULL, add, (LPARAM)&all);
  return all.count;
}

static enum outcome copy(HDC from, const struct screen *of, struct bytes *file) {
  BITMAPINFO how;
  void *pixels = NULL;
  memset(&how, 0, sizeof how);
  how.bmiHeader.biSize = sizeof how.bmiHeader;
  how.bmiHeader.biWidth = (LONG)of->width;
  /* The first row is the one at the top. */
  how.bmiHeader.biHeight = -(LONG)of->height;
  how.bmiHeader.biPlanes = 1;
  how.bmiHeader.biBitCount = 32;
  HDC into = CreateCompatibleDC(from);
  HBITMAP map = CreateDIBSection(from, &how, DIB_RGB_COLORS, &pixels, NULL, 0);
  HGDIOBJ before = into != NULL && map != NULL ? SelectObject(into, map) : NULL;
  bool good = before != NULL && pixels != NULL &&
              BitBlt(into, 0, 0, (int)of->width, (int)of->height, from, of->x, of->y,
                     SRCCOPY | CAPTUREBLT) != 0 &&
              GdiFlush() != 0;
  /* It was locked meanwhile, so the picture can be black or show what nobody chose to show. */
  good = good && presence_here() == PRESENT && qoi_write(pixels, of->width, of->height, file);
  if (before != NULL) (void)SelectObject(into, before);
  if (map != NULL) (void)DeleteObject(map);
  if (into != NULL) (void)DeleteDC(into);
  return good ? DONE : FAILED;
}

enum outcome view_picture(struct view *v, const struct screen *of, struct bytes *file) {
  if (v->lost || presence_here() != PRESENT) return FAILED;
  HDC from = GetDC(NULL);
  if (from == NULL) return FAILED;
  enum outcome is = copy(from, of, file);
  (void)ReleaseDC(NULL, from);
  return is;
}
