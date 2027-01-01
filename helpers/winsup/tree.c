#include "tree.h"

#include <stdlib.h>
#include <string.h>

wchar_t *tree_inside(const wchar_t *folder, const wchar_t *name) {
  size_t len = wcslen(folder);
  wchar_t *out = malloc((len + wcslen(name) + 2) * sizeof *out);
  if (out == NULL) {
    SetLastError(ERROR_NOT_ENOUGH_MEMORY);
    return NULL;
  }
  (void)wcscpy(out, folder);
  if (out[len - 1] != L'\\') out[len++] = L'\\';
  (void)wcscpy(out + len, name);
  return out;
}

bool tree_list(const wchar_t *folder, bool (*each)(const WIN32_FIND_DATAW *entry, void *given), void *given) {
  WIN32_FIND_DATAW entry;
  wchar_t *all = tree_inside(folder, L"*");
  if (all == NULL) return false;
  HANDLE found = FindFirstFileExW(all, FindExInfoBasic, &entry, FindExSearchNameMatch, NULL, 0);
  free(all);
  if (found == INVALID_HANDLE_VALUE) return GetLastError() == ERROR_FILE_NOT_FOUND;
  bool good = true;
  do {
    if (wcscmp(entry.cFileName, L".") != 0 && wcscmp(entry.cFileName, L"..") != 0) good = each(&entry, given);
  } while (good && FindNextFileW(found, &entry));
  DWORD code = GetLastError();
  (void)FindClose(found);
  SetLastError(code);
  return good && code == ERROR_NO_MORE_FILES;
}

struct pair {
  const wchar_t *from;
  const wchar_t *to;
  int64_t *count;
};

static bool copy_one(const wchar_t *from, const wchar_t *to, int64_t *count);

static bool copy_entry(const WIN32_FIND_DATAW *entry, void *given) {
  const struct pair *p = given;
  wchar_t *from = tree_inside(p->from, entry->cFileName);
  wchar_t *to = tree_inside(p->to, entry->cFileName);
  bool good = from != NULL && to != NULL && copy_one(from, to, p->count);
  DWORD code = GetLastError();
  free(from);
  free(to);
  SetLastError(code);
  return good;
}

static bool copy_link(const wchar_t *from, const wchar_t *to, bool folder) {
  struct link link;
  HANDLE file = open_itself(from, 0);
  if (file == INVALID_HANDLE_VALUE) return false;
  bool good = link_read(file, &link);
  (void)CloseHandle(file);
  /* A link of another kind belongs to a program that Koda does not know. */
  if (!good) SetLastError(ERROR_NOT_SUPPORTED);
  else good = link.junction ? junction_make(to, link.target) : link_make(to, link.target, folder);
  DWORD code = GetLastError();
  free(link.target);
  SetLastError(code);
  return good;
}

static bool copy_one(const wchar_t *from, const wchar_t *to, int64_t *count) {
  WIN32_FIND_DATAW entry;
  HANDLE found = FindFirstFileExW(from, FindExInfoBasic, &entry, FindExSearchNameMatch, NULL, 0);
  if (found == INVALID_HANDLE_VALUE) return false;
  (void)FindClose(found);
  bool folder = (entry.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  ++*count;
  if ((entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 && IsReparseTagNameSurrogate(entry.dwReserved0))
    return copy_link(from, to, folder);
  if (!folder) return CopyFileExW(from, to, NULL, NULL, NULL, COPY_FILE_FAIL_IF_EXISTS) != 0;
  struct pair p = {from, to, count};
  return CreateDirectoryW(to, NULL) && tree_list(from, copy_entry, &p);
}

/* `to` may not lie in `from`, or the copy would never end. */
static bool apart(const wchar_t *from, const wchar_t *to) {
  wchar_t *above = _wcsdup(to);
  wchar_t *cut = above == NULL ? NULL : wcsrchr(above, L'\\');
  if (cut == NULL) {
    free(above);
    SetLastError(ERROR_INVALID_NAME);
    return false;
  }
  /* The top of a drive keeps its slash. */
  cut[cut > above && cut[-1] == L':' ? 1 : 0] = 0;
  wchar_t *a = real_path(from);
  wchar_t *b = real_path(above);
  free(above);
  bool good = a != NULL && b != NULL;
  if (good) {
    size_t len = wcslen(a);
    if (len > 0 && a[len - 1] == L'\\') len--;
    if (_wcsnicmp(a, b, len) == 0 && (b[len] == 0 || b[len] == L'\\')) {
      SetLastError(ERROR_BAD_ARGUMENTS);
      good = false;
    }
  }
  DWORD code = GetLastError();
  free(a);
  free(b);
  SetLastError(code);
  return good;
}

static bool is_plain_folder(const wchar_t *path) {
  DWORD kind = GetFileAttributesW(path);
  return kind != INVALID_FILE_ATTRIBUTES && (kind & FILE_ATTRIBUTE_DIRECTORY) != 0 &&
         (kind & FILE_ATTRIBUTE_REPARSE_POINT) == 0;
}

bool tree_copy(const wchar_t *from, const wchar_t *to, int64_t *count) {
  *count = 0;
  if (is_plain_folder(from) && !apart(from, to)) return false;
  if (GetFileAttributesW(to) != INVALID_FILE_ATTRIBUTES) {
    SetLastError(ERROR_ALREADY_EXISTS);
    return false;
  }
  if (copy_one(from, to, count)) return true;
  DWORD code = GetLastError();
  /* Half a copy is worse than none. What was there before is refused above. */
  if (code != ERROR_ALREADY_EXISTS && code != ERROR_FILE_EXISTS) (void)tree_remove(to);
  SetLastError(code);
  return false;
}

static bool remove_entry(const WIN32_FIND_DATAW *entry, void *given) {
  wchar_t *path = tree_inside(given, entry->cFileName);
  bool good = path != NULL && tree_remove(path);
  DWORD code = GetLastError();
  free(path);
  SetLastError(code);
  return good;
}

bool tree_remove(const wchar_t *path) {
  DWORD kind = GetFileAttributesW(path);
  if (kind == INVALID_FILE_ATTRIBUTES) return false;
  if ((kind & FILE_ATTRIBUTE_READONLY) != 0) (void)SetFileAttributesW(path, kind & ~(DWORD)FILE_ATTRIBUTE_READONLY);
  if ((kind & FILE_ATTRIBUTE_DIRECTORY) == 0) return DeleteFileW(path) != 0;
  /* Of a link to a folder only the link goes. */
  if ((kind & FILE_ATTRIBUTE_REPARSE_POINT) == 0) {
    wchar_t *folder = _wcsdup(path);
    bool good = folder != NULL && tree_list(folder, remove_entry, folder);
    DWORD code = GetLastError();
    free(folder);
    SetLastError(code);
    if (!good) return false;
  }
  return RemoveDirectoryW(path) != 0;
}

bool tree_move(const wchar_t *from, const wchar_t *to, int64_t *count) {
  *count = 1;
  if (MoveFileExW(from, to, MOVEFILE_WRITE_THROUGH)) return true;
  if (GetLastError() != ERROR_NOT_SAME_DEVICE) return false;
  return tree_copy(from, to, count) && tree_remove(from);
}
