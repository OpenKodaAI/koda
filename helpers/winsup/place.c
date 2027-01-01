#include "place.h"

#include <stdlib.h>
#include <string.h>
#include <winioctl.h>

static bool part_is(const wchar_t *part, size_t len, const wchar_t *name) {
  return wcslen(name) == len && _wcsnicmp(part, name, len) == 0;
}

/* `NUL.txt` is the device too. The digits can also be the raised ones of Latin-1. */
static bool is_device(const wchar_t *part, size_t len) {
  static const wchar_t *const whole[] = {L"CON", L"PRN", L"AUX", L"NUL", L"CONIN$", L"CONOUT$", L"CLOCK$"};
  size_t name = 0;
  while (name < len && part[name] != L'.') name++;
  while (name > 0 && part[name - 1] == L' ') name--;
  for (size_t i = 0; i < sizeof whole / sizeof *whole; i++)
    if (part_is(part, name, whole[i])) return true;
  if (name != 4 || (_wcsnicmp(part, L"COM", 3) != 0 && _wcsnicmp(part, L"LPT", 3) != 0)) return false;
  return (part[3] >= L'0' && part[3] <= L'9') || part[3] == 0xb9 || part[3] == 0xb2 || part[3] == 0xb3;
}

static bool good_part(const wchar_t *part, size_t len) {
  if (len == 0 || len > 255 || part[len - 1] == L'.' || part[len - 1] == L' ' || is_device(part, len)) return false;
  for (size_t i = 0; i < len; i++)
    if (part[i] < 0x20 || wcschr(L"<>:\"|?*", part[i]) != NULL) return false;
  return true;
}

wchar_t *place(const wchar_t *path) {
  size_t len = wcslen(path);
  bool share = len > 2 && (path[0] == L'\\' || path[0] == L'/') && (path[1] == L'\\' || path[1] == L'/');
  bool drive = len >= 3 && ((path[0] | 32) >= L'a' && (path[0] | 32) <= L'z') && path[1] == L':' &&
               (path[2] == L'\\' || path[2] == L'/');
  if ((!share && !drive) || len > 32000) return NULL;
  wchar_t *out = malloc((len + 16) * sizeof *out);
  if (out == NULL) return NULL;
  (void)wcscpy(out, share ? L"\\\\?\\UNC\\" : L"\\\\?\\");
  size_t put = wcslen(out);
  size_t at = share ? 2 : 0;
  if (drive) {
    out[put++] = path[0];
    out[put++] = L':';
    at = 3;
  }
  size_t parts = 0;
  bool good = true;
  while (good && at < len) {
    size_t end = at;
    while (end < len && path[end] != L'\\' && path[end] != L'/') end++;
    good = good_part(path + at, end - at);
    if (drive || parts > 0) out[put++] = L'\\';
    for (; at < end; at++) out[put++] = path[at];
    parts++;
    at = end + 1;
  }
  /* A share has a server and a name. The top of a drive ends with its slash. */
  if (share && parts < 2) good = false;
  if (drive && parts == 0) out[put++] = L'\\';
  out[put] = 0;
  if (good) return out;
  free(out);
  return NULL;
}

wchar_t *want_place(const struct request *r, const char *name) {
  wchar_t *text = want_text(r, name);
  wchar_t *out = text == NULL ? NULL : place(text);
  free(text);
  return out;
}

wchar_t *shown(wchar_t *path) {
  if (wcsncmp(path, L"\\\\?\\UNC\\", 8) == 0) {
    path[6] = L'\\';
    return path + 6;
  }
  return wcsncmp(path, L"\\\\?\\", 4) == 0 ? path + 4 : path;
}

HANDLE open_itself(const wchar_t *path, DWORD access) {
  return CreateFileW(path, access, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
                     FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
}

wchar_t *real_path(const wchar_t *path) {
  HANDLE file = CreateFileW(path, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                            OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (file == INVALID_HANDLE_VALUE) return NULL;
  wchar_t *out = NULL;
  DWORD need = GetFinalPathNameByHandleW(file, NULL, 0, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  if (need > 0 && (out = malloc(((size_t)need + 1) * sizeof *out)) != NULL) {
    DWORD got = GetFinalPathNameByHandleW(file, out, need + 1, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    if (got == 0 || got > need) {
      free(out);
      out = NULL;
    }
  }
  DWORD code = GetLastError();
  (void)CloseHandle(file);
  SetLastError(code);
  return out;
}

/* The layout of REPARSE_DATA_BUFFER, which the headers for programs do not have. */
enum { HEAD = 8, NAMES = 8, FLAGS = 4, REPARSE_MAX = 16 * 1024 };

static USHORT short_at(const unsigned char *data, size_t at) { return (USHORT)(data[at] | data[at + 1] << 8); }

bool link_read(HANDLE file, struct link *out) {
  unsigned char *data = malloc(REPARSE_MAX);
  DWORD got = 0;
  DWORD tag = 0;
  memset(out, 0, sizeof *out);
  if (data != NULL && DeviceIoControl(file, FSCTL_GET_REPARSE_POINT, NULL, 0, data, REPARSE_MAX, &got, NULL) &&
      got >= HEAD + NAMES + FLAGS)
    memcpy(&tag, data, sizeof tag);
  if (tag == IO_REPARSE_TAG_SYMLINK || tag == IO_REPARSE_TAG_MOUNT_POINT) {
    out->junction = tag == IO_REPARSE_TAG_MOUNT_POINT;
    size_t base = HEAD + NAMES + (out->junction ? 0 : FLAGS);
    out->relative = !out->junction && (data[HEAD + NAMES] & 1) != 0;
    /* The name for the system comes first and always, the one for people can be empty. */
    size_t at = base + short_at(data, HEAD);
    size_t len = short_at(data, HEAD + 2);
    if (at + len <= got && (out->target = calloc(len / 2 + 1, sizeof(wchar_t))) != NULL)
      memcpy(out->target, data + at, len / 2 * 2);
  }
  free(data);
  if (out->target != NULL && wcsncmp(out->target, L"\\??\\", 4) == 0) out->target[1] = L'\\';
  return out->target != NULL;
}

bool link_make(const wchar_t *path, const wchar_t *target, bool folder) {
  DWORD flags = folder ? SYMBOLIC_LINK_FLAG_DIRECTORY : 0;
  /* The second flag is for the developer mode. Systems before it refuse the flag itself. */
  if (CreateSymbolicLinkW(path, target, flags | 0x2)) return true;
  return GetLastError() == ERROR_INVALID_PARAMETER && CreateSymbolicLinkW(path, target, flags);
}

bool junction_make(const wchar_t *path, const wchar_t *target) {
  size_t len = wcslen(target) * sizeof(wchar_t);
  size_t size = HEAD + NAMES + len + 2 * sizeof(wchar_t);
  if (size > REPARSE_MAX) {
    SetLastError(ERROR_FILENAME_EXCED_RANGE);
    return false;
  }
  if (!CreateDirectoryW(path, NULL)) return false;
  unsigned char *data = calloc(1, size);
  HANDLE file = open_itself(path, GENERIC_WRITE);
  bool good = false;
  DWORD got = 0;
  if (data != NULL && file != INVALID_HANDLE_VALUE) {
    DWORD tag = IO_REPARSE_TAG_MOUNT_POINT;
    USHORT part[5] = {(USHORT)(size - HEAD), 0, 0, 0, 0};
    memcpy(data, &tag, sizeof tag);
    memcpy(data + 4, part, sizeof(USHORT));
    USHORT names[4] = {0, (USHORT)len, (USHORT)(len + sizeof(wchar_t)), 0};
    memcpy(data + HEAD, names, sizeof names);
    memcpy(data + HEAD + NAMES, target, len);
    /* `\\?\` for programs is `\??\` for the system. */
    if (wcsncmp(target, L"\\\\?\\", 4) == 0) data[HEAD + NAMES + 2] = '?';
    good = DeviceIoControl(file, FSCTL_SET_REPARSE_POINT, data, (DWORD)size, NULL, 0, &got, NULL) != 0;
  }
  DWORD code = GetLastError();
  if (file != INVALID_HANDLE_VALUE) (void)CloseHandle(file);
  free(data);
  if (!good) (void)RemoveDirectoryW(path);
  SetLastError(code);
  return good;
}
