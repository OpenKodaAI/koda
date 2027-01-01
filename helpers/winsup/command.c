#include "command.h"

#include <stdlib.h>
#include <wchar.h>
#include <string.h>

/* `CreateProcessW` takes 32,767 characters with the final zero, and `cmd.exe` 8,191. */
enum { LINE_MAX_UNITS = 32767, VARIABLE_PREFIX = 9 };

static bool add(struct bytes *to, const wchar_t *text, size_t len) {
  return bytes_add(to, text, len * sizeof *text, REQUEST_LIMIT * 4);
}
static bool add_all(struct bytes *to, const wchar_t *text) { return add(to, text, wcslen(text)); }

/* The rules that `CommandLineToArgvW` reads back: a backslash counts only before a quote. */
static bool quoted(struct bytes *line, const wchar_t *text) {
  bool good = add(line, L"\"", 1);
  size_t slashes = 0;
  for (; good && *text != 0; text++) {
    if (*text == L'"')
      for (size_t i = 0; good && i <= slashes; i++) good = add(line, L"\\", 1);
    slashes = *text == L'\\' ? slashes + 1 : 0;
    good = good && add(line, text, 1);
  }
  for (size_t i = 0; good && i < slashes; i++) good = add(line, L"\\", 1);
  return good && add(line, L"\"", 1);
}

/* As Node does it: quotes only where they are needed, because `cmd.exe` reads `"/c"` as a name. */
static bool argument(struct bytes *line, const wchar_t *text) {
  return *text == 0 || wcspbrk(text, L" \t\n\v\"") != NULL ? quoted(line, text) : add_all(line, text);
}

static size_t name_length(const wchar_t *variable) {
  /* Windows has variables like `=C:`, so the first character does not count. */
  const wchar_t *equals = variable[0] == 0 ? NULL : wcschr(variable + 1, L'=');
  return equals == NULL ? 0 : (size_t)(equals - variable);
}

static int by_name(const void *a, const void *b) {
  const wchar_t *x = *(wchar_t *const *)a;
  const wchar_t *y = *(wchar_t *const *)b;
  return CompareStringOrdinal(x, (int)name_length(x), y, (int)name_length(y), TRUE) - CSTR_EQUAL;
}

static wchar_t *joined(const wchar_t *name, const wchar_t *value) {
  size_t a = wcslen(name);
  size_t b = wcslen(value);
  wchar_t *made = malloc((a + b + 2) * sizeof *made);
  if (made == NULL) return NULL;
  memcpy(made, name, a * sizeof *made);
  made[a] = L'=';
  memcpy(made + a + 1, value, (b + 1) * sizeof *made);
  return made;
}

static wchar_t *own_variable(const wchar_t *name) {
  wchar_t *value = malloc(LINE_MAX_UNITS * sizeof *value);
  DWORD len = value == NULL ? 0 : GetEnvironmentVariableW(name, value, LINE_MAX_UNITS);
  wchar_t *made = len > 0 && len < LINE_MAX_UNITS ? joined(name, value) : NULL;
  if (value != NULL) wipe(value, LINE_MAX_UNITS * sizeof *value);
  free(value);
  return made;
}

static bool block(struct command *c, struct texts *all) {
  struct bytes text = {0};
  bool good = true;
  if (all->count > 0) qsort(all->at, all->count, sizeof *all->at, by_name);
  for (size_t i = 0; good && i < all->count; i++) {
    /* Two values of one name: which one counts would depend on the reader. */
    good = name_length(all->at[i]) > 0 && (i == 0 || by_name(&all->at[i - 1], &all->at[i]) != 0) &&
           add(&text, all->at[i], wcslen(all->at[i]) + 1);
  }
  good = good && add(&text, L"\0", all->count == 0 ? 2 : 1);
  if (!good) {
    bytes_free(&text);
    SetLastError(ERROR_BAD_ENVIRONMENT);
    return false;
  }
  c->block = (wchar_t *)text.data;
  return true;
}

static const wchar_t *value_of(const struct texts *all, const wchar_t *name) {
  size_t len = wcslen(name);
  for (size_t i = 0; i < all->count; i++)
    if (name_length(all->at[i]) == len && _wcsnicmp(all->at[i], name, len) == 0)
      return all->at[i] + len + 1;
  return NULL;
}

static bool full_path(const wchar_t *path) {
  bool letter = (path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z');
  return (letter && path[1] == L':' && (path[2] == L'\\' || path[2] == L'/')) ||
         (path[0] == L'\\' && path[1] == L'\\');
}

static bool is_file(const wchar_t *path) {
  DWORD kind = GetFileAttributesW(path);
  return kind != INVALID_FILE_ATTRIBUTES && (kind & FILE_ATTRIBUTE_DIRECTORY) == 0;
}

/* `SearchPathW` with an empty path would look in the current folder, which a project controls. */
static wchar_t *find(const wchar_t *name, const struct texts *all) {
  static const wchar_t *const endings[] = {L".exe", L".com", L".cmd", L".bat", L""};
  wchar_t *found = malloc(LINE_MAX_UNITS * sizeof *found);
  if (found == NULL) return NULL;
  if (full_path(name)) {
    if (wcslen(name) < LINE_MAX_UNITS && is_file(name)) return wcscpy(found, name);
  } else if (wcspbrk(name, L"\\/:\"") == NULL && name[0] != 0) {
    const wchar_t *path = value_of(all, L"PATH");
    bool ended = wcschr(name, L'.') != NULL;
    while (path != NULL && *path != 0) {
      size_t len = wcscspn(path, L";");
      for (size_t i = ended ? 4 : 0; full_path(path) && i < (ended ? 5U : 4U); i++) {
        int put = swprintf(found, LINE_MAX_UNITS, L"%.*ls\\%ls%ls", (int)len, path, name, endings[i]);
        if (put > 0 && put < LINE_MAX_UNITS && is_file(found)) return found;
      }
      path += len;
      if (*path == L';') path++;
    }
  }
  free(found);
  SetLastError(ERROR_FILE_NOT_FOUND);
  return NULL;
}

static bool ends_with(const wchar_t *text, const wchar_t *end) {
  size_t a = wcslen(text);
  size_t b = wcslen(end);
  return a > b && _wcsicmp(text + a - b, end) == 0;
}

/*
 * One text on the line of `cmd.exe`, in quotes. A doubled quote leaves `cmd.exe` between quotes, and
 * the program behind the batch file reads it as one. `%cd:~,%` stands for nothing and keeps a `%` from
 * the name of a variable. A line break would end the line, so there is no way to write it.
 */
static bool batch_text(struct bytes *line, const wchar_t *text) {
  if (wcspbrk(text, L"\r\n") != NULL) {
    SetLastError(ERROR_BAD_ARGUMENTS);
    return false;
  }
  bool good = add(line, L"\"", 1);
  size_t slashes = 0;
  for (; good && *text != 0; text++) {
    if (*text == L'"') {
      for (size_t i = 0; good && i < slashes; i++) good = add(line, L"\\", 1);
      good = good && add(line, L"\"", 1);
    } else if (*text == L'%') {
      good = add_all(line, L"%%cd:~,");
    }
    slashes = *text == L'\\' ? slashes + 1 : 0;
    good = good && add(line, text, 1);
  }
  for (size_t i = 0; good && i < slashes; i++) good = add(line, L"\\", 1);
  return good && add(line, L"\"", 1);
}

/* `/v:off` counts in the batch file too, where `!x!` would else be a variable (R5351). */
static bool batch(struct command *c, const struct texts *argv, struct bytes *line) {
  wchar_t folder[MAX_PATH];
  UINT len = GetSystemDirectoryW(folder, MAX_PATH);
  wchar_t *shell = len == 0 || len >= MAX_PATH ? NULL : malloc((len + 9) * sizeof *shell);
  if (shell == NULL) return false;
  (void)wcscpy(shell, folder);
  (void)wcscat(shell, L"\\cmd.exe");
  bool good = quoted(line, shell) && add_all(line, L" /e:on /v:off /d /s /c \"") && batch_text(line, c->program);
  for (size_t i = 1; good && i < argv->count; i++) good = add(line, L" ", 1) && batch_text(line, argv->at[i]);
  free(c->program);
  c->program = shell;
  return good && add_all(line, L"\"");
}

bool command_make(struct command *c, const struct texts *argv, const struct texts *keep,
                  const struct texts *set) {
  struct texts all = {calloc(keep->count + set->count + 1, sizeof(wchar_t *)), 0};
  struct bytes line = {0};
  bool good = all.at != NULL && argv->count > 0;
  memset(c, 0, sizeof *c);
  for (size_t i = 0; good && i < set->count; i++) {
    good = (all.at[all.count] = _wcsdup(set->at[i])) != NULL && name_length(set->at[i]) > 0;
    if (all.at[all.count] != NULL) all.count++;
  }
  for (size_t i = 0; good && i < keep->count; i++) {
    wchar_t *own = value_of(&all, keep->at[i]) == NULL ? own_variable(keep->at[i]) : NULL;
    if (own != NULL) all.at[all.count++] = own;
  }
  if (!good) SetLastError(ERROR_BAD_ENVIRONMENT);
  good = good && (c->program = find(argv->at[0], &all)) != NULL;
  if (good && (ends_with(c->program, L".cmd") || ends_with(c->program, L".bat"))) {
    good = batch(c, argv, &line);
  } else {
    good = good && quoted(&line, c->program);
    for (size_t i = 1; good && i < argv->count; i++) good = add(&line, L" ", 1) && argument(&line, argv->at[i]);
  }
  good = good && add(&line, L"", 1);
  if (good && line.len / sizeof(wchar_t) > LINE_MAX_UNITS) {
    SetLastError(ERROR_FILENAME_EXCED_RANGE);
    good = false;
  }
  good = good && block(c, &all);
  if (good) c->line = (wchar_t *)line.data;
  else bytes_free(&line);
  DWORD code = GetLastError();
  texts_free(&all);
  if (!good) command_free(c);
  SetLastError(code);
  return good;
}

void command_free(struct command *c) {
  free(c->program);
  free(c->line);
  if (c->block != NULL) {
    size_t len = 0;
    while (c->block[len] != 0 || c->block[len + 1] != 0) len++;
    wipe(c->block, len * sizeof *c->block);
    free(c->block);
  }
  memset(c, 0, sizeof *c);
}
