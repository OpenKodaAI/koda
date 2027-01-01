/* Paths of a Windows host. Only full paths of a drive or of a share are taken. */
#ifndef KODA_PLACE_H
#define KODA_PLACE_H

#include "request.h"

/**
 * The path in the form `\\?\…`, which Windows takes as it is and at any length. NULL for a path
 * that means something else than it says: relative, with `.` or `..`, with a stream after `:`,
 * with a name of a device, or with a part that ends in a dot or a space. The caller frees it.
 */
wchar_t *place(const wchar_t *path);
/** The same for a member of the request. */
wchar_t *want_place(const struct request *r, const char *name);
/** Takes `\\?\` off again. It writes into the text and returns a place in it. */
wchar_t *shown(wchar_t *path);

/** Opens what the name stands for, never what a link points to. */
HANDLE open_itself(const wchar_t *path, DWORD access);
/** The real path of what the name leads to, with the links followed. NULL with the last error set. */
wchar_t *real_path(const wchar_t *path);

/** What a link holds, or false when it is no symbolic link and no junction. */
struct link {
  wchar_t *target;
  bool junction;
  bool relative;
};
bool link_read(HANDLE file, struct link *out);
bool link_make(const wchar_t *path, const wchar_t *target, bool folder);
bool junction_make(const wchar_t *path, const wchar_t *target);

#endif
