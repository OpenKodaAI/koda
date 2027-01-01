#include "request.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../common/platform.h"
#include "../win32/text.h"

static bool accept_line(struct request *r) {
  struct span ignored;
  r->root = (struct span){(const char *)r->line.data, r->line.len};
  return r->line.len > 0 && json_valid(r->root) && json_member(r->root, "", &ignored) == JSON_ABSENT;
}

bool request_take(struct request *r) {
  static const wchar_t *const name = L"KODA_WINSUP_REQUEST";
  DWORD room = GetEnvironmentVariableW(name, NULL, 0);
  if (room == 0) return request_read(r, GetStdHandle(STD_INPUT_HANDLE));
  memset(r, 0, sizeof *r);
  wchar_t *value = calloc(room, sizeof *value);
  bool good = value != NULL && GetEnvironmentVariableW(name, value, room) == room - 1;
  int size = good ? WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value, -1, NULL, 0, NULL, NULL) : 0;
  char *text = size > 1 ? malloc((size_t)size) : NULL;
  good = text != NULL && WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value, -1, text, size, NULL, NULL) == size &&
         bytes_add(&r->line, text, (size_t)size - 1, REQUEST_LIMIT);
  if (text != NULL) wipe(text, (size_t)size);
  if (value != NULL) wipe(value, room * sizeof *value);
  free(text);
  free(value);
  (void)SetEnvironmentVariableW(name, NULL);
  return good && accept_line(r);
}

bool request_read(struct request *r, HANDLE from) {
  char byte;
  DWORD got;
  memset(r, 0, sizeof *r);
  for (;;) {
    /* One byte at a time: the pipe cannot take back what comes after the line. */
    if (!ReadFile(from, &byte, 1, &got, NULL) || got == 0 || byte == '\n') break;
    if (!bytes_add(&r->line, &byte, 1, REQUEST_LIMIT)) return false;
  }
  return accept_line(r);
}

void request_free(struct request *r) { bytes_free(&r->line); }

static wchar_t *wide(struct span value) {
  struct bytes text = {0};
  wchar_t *made = json_is_string(value) && json_text(value, &text, REQUEST_LIMIT * 2)
                      ? widen((const char *)text.data)
                      : NULL;
  bytes_free(&text);
  return made;
}

wchar_t *want_text(const struct request *r, const char *name) {
  struct span value;
  return json_member(r->root, name, &value) == JSON_FOUND ? wide(value) : NULL;
}

bool want_number(const struct request *r, const char *name, int64_t least, int64_t most, int64_t *out) {
  struct span value;
  return json_member(r->root, name, &value) == JSON_FOUND && json_integer(value, out) &&
         *out >= least && *out <= most;
}

bool want_flag(const struct request *r, const char *name, bool *out) {
  struct span value;
  *out = false;
  switch (json_member(r->root, name, &value)) {
    case JSON_ABSENT: return true;
    case JSON_FOUND: break;
    default: return false;
  }
  *out = value.at[0] == 't';
  return *out || value.at[0] == 'f';
}

bool want_texts(const struct request *r, const char *name, struct texts *out) {
  struct span list;
  struct span item;
  size_t at = 0;
  size_t room = 0;
  enum json_found found = json_member(r->root, name, &list);
  memset(out, 0, sizeof *out);
  if (found != JSON_FOUND) return found == JSON_ABSENT;
  while ((found = json_item(list, &at, &item)) == JSON_FOUND) {
    if (out->count == room) {
      room = room == 0 ? 16 : room * 2;
      wchar_t **more = realloc(out->at, room * sizeof *more);
      if (more == NULL) return false;
      out->at = more;
    }
    out->at[out->count] = wide(item);
    if (out->at[out->count] == NULL) return false;
    out->count++;
  }
  return found == JSON_ABSENT;
}

void texts_free(struct texts *t) {
  for (size_t i = 0; i < t->count; i++) {
    wipe(t->at[i], wcslen(t->at[i]) * sizeof(wchar_t));
    free(t->at[i]);
  }
  free(t->at);
  memset(t, 0, sizeof *t);
}

bool plain_name(const wchar_t *name) {
  size_t len = 0;
  for (; name[len] != 0; len++) {
    wchar_t c = name[len];
    bool good = (c >= L'a' && c <= L'z') || (c >= L'A' && c <= L'Z') || (c >= L'0' && c <= L'9') ||
                c == L'-' || c == L'_';
    if (!good || len >= 100) return false;
  }
  return len > 0;
}

static char mark[104];

bool mark_read(const struct request *r) {
  struct span value;
  if (json_member(r->root, "mark", &value) == JSON_ABSENT) return true;
  wchar_t *text = want_text(r, "mark");
  bool good = text != NULL && plain_name(text);
  /* A plain name has one byte for each character. */
  for (size_t i = 0; good && i <= wcslen(text); i++) mark[i] = (char)text[i];
  free(text);
  return good;
}

bool marked(void) { return mark[0] != 0; }

static bool put_all(DWORD stream, const char *text) {
  DWORD put = 0;
  DWORD len = (DWORD)strlen(text);
  return WriteFile(GetStdHandle(stream), text, len, &put, NULL) && put == len;
}

bool mark_output(void) {
  char line[112];
  (void)snprintf(line, sizeof line, "%s\n", mark);
  return put_all(STD_OUTPUT_HANDLE, line);
}

bool mark_say(const char *words) {
  char line[240];
  (void)snprintf(line, sizeof line, "%s%s%s\n", mark, words == NULL ? "" : " ", words == NULL ? "" : words);
  return put_all(STD_ERROR_HANDLE, line);
}

void say(struct bytes *out, const char *text) { (void)bytes_text(out, text, SIZE_MAX / 2); }

void say_number(struct bytes *out, int64_t number) {
  char text[32];
  (void)snprintf(text, sizeof text, "%lld", (long long)number);
  say(out, text);
}

void say_text(struct bytes *out, const wchar_t *text) {
  if (text == NULL) {
    say(out, "null");
    return;
  }
  say(out, "\"");
  for (; *text != 0; text++) {
    char part[8];
    unsigned c = *text;
    bool pair = c >= 0xd800 && c <= 0xdbff && text[1] >= 0xdc00 && text[1] <= 0xdfff;
    if (c == '"' || c == '\\') (void)snprintf(part, sizeof part, "\\%c", (char)c);
    else if (c < 0x20 || c == 0x7f || (c >= 0xd800 && c <= 0xdfff && !pair))
      (void)snprintf(part, sizeof part, "\\u%04x", c);
    else {
      int size = WideCharToMultiByte(CP_UTF8, 0, text, pair ? 2 : 1, part, sizeof part - 1, NULL, NULL);
      part[size > 0 ? size : 0] = '\0';
      if (pair) text++;
    }
    say(out, part);
  }
  say(out, "\"");
}

static bool (*instead)(const char *line);
void answer_through(bool (*write)(const char *line)) { instead = write; }

int answer(struct bytes *out) {
  say(out, "\n");
  bool good = instead == NULL ? output_write(out->data, out->len, now_ms() + 30000)
                              : bytes_add(out, "", 1, SIZE_MAX / 2) && instead((const char *)out->data);
  bytes_free(out);
  return good ? 0 : 1;
}

int refuse(const char *error, DWORD code) {
  if (marked()) {
    char words[64];
    (void)snprintf(words, sizeof words, "fail %s", error);
    (void)mark_say(words);
    return 1;
  }
  struct bytes out = {0};
  say(&out, "{\"error\":\"");
  say(&out, error);
  say(&out, "\",\"code\":");
  say_number(&out, code);
  say(&out, "}");
  (void)answer(&out);
  return 1;
}

int refuse_last(void) {
  DWORD code = GetLastError();
  switch (code) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
    case ERROR_INVALID_NAME:
    case ERROR_BAD_NETPATH: return refuse("not_found", code);
    case ERROR_FILE_EXISTS:
    case ERROR_ALREADY_EXISTS:
    case ERROR_DIR_NOT_EMPTY: return refuse("exists", code);
    case ERROR_ACCESS_DENIED:
    case ERROR_ACCESS_DISABLED_BY_POLICY: return refuse("denied", code);
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION: return refuse("in_use", code);
    case ERROR_DISK_FULL:
    case ERROR_HANDLE_DISK_FULL: return refuse("disk_full", code);
    case ERROR_PRIVILEGE_NOT_HELD: return refuse("privilege", code);
    case ERROR_NOT_SAME_DEVICE: return refuse("other_volume", code);
    default: return refuse("system", code);
  }
}
