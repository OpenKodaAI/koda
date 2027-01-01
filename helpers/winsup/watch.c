#include "watch.h"

#include <stdlib.h>
#include <string.h>

#include "place.h"

enum { ROOTS = MAXIMUM_WAIT_OBJECTS / 2, ROOM = 64 * 1024 };

struct root {
  HANDLE folder;
  OVERLAPPED work;
  /* Windows wants it on a border of four bytes. */
  DWORD *room;
};

static bool listen_to(struct root *root) {
  const DWORD kinds = FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_SIZE |
                      FILE_NOTIFY_CHANGE_LAST_WRITE | FILE_NOTIFY_CHANGE_CREATION;
  return ReadDirectoryChangesW(root->folder, root->room, ROOM, TRUE, kinds, NULL, &root->work, NULL) != 0;
}

static bool open_root(struct root *root, const wchar_t *path) {
  wchar_t *full = place(path);
  if (full == NULL) {
    SetLastError(ERROR_INVALID_NAME);
    return false;
  }
  root->folder = CreateFileW(full, FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                             OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED, NULL);
  DWORD code = GetLastError();
  free(full);
  SetLastError(code);
  if (root->folder == INVALID_HANDLE_VALUE) return false;
  root->room = malloc(ROOM);
  root->work.hEvent = CreateEventW(NULL, FALSE, FALSE, NULL);
  return root->room != NULL && root->work.hEvent != NULL && listen_to(root);
}

static void say_change(struct bytes *out, const FILE_NOTIFY_INFORMATION *info) {
  size_t len = info->FileNameLength / sizeof(wchar_t);
  wchar_t *name = calloc(len + 1, sizeof *name);
  if (name == NULL) return;
  memcpy(name, info->FileName, len * sizeof *name);
  bool gone = info->Action == FILE_ACTION_REMOVED || info->Action == FILE_ACTION_RENAMED_OLD_NAME;
  bool new = info->Action == FILE_ACTION_ADDED || info->Action == FILE_ACTION_RENAMED_NEW_NAME;
  say(out, gone ? "[\"remove\"," : new ? "[\"add\"," : "[\"change\",");
  say_text(out, name);
  say(out, "]");
  free(name);
}

static int say_note(size_t index, const char *note) {
  struct bytes out = {0};
  say(&out, "{\"root\":");
  say_number(&out, (int64_t)index);
  say(&out, note);
  return answer(&out);
}

static int say_changes(size_t index, const struct root *root, DWORD got) {
  struct bytes out = {0};
  say(&out, "{\"root\":");
  say_number(&out, (int64_t)index);
  say(&out, ",\"changes\":[");
  const unsigned char *at = (const unsigned char *)root->room;
  for (DWORD from = 0; from < got;) {
    const FILE_NOTIFY_INFORMATION *info = (const void *)(at + from);
    if (from > 0) say(&out, ",");
    say_change(&out, info);
    if (info->NextEntryOffset == 0) break;
    from += info->NextEntryOffset;
  }
  say(&out, "]}");
  return answer(&out);
}

/* The desktop closes the input when it stops listening, and so does a lost connection. */
static DWORD WINAPI until_input_ends(void *given) {
  char rest[256];
  DWORD got;
  (void)given;
  while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), rest, sizeof rest, &got, NULL) && got > 0) {
  }
  ExitProcess(0);
}

/* What one signal of a folder means. False when the folder is no more or nobody listens. */
static bool tell(size_t index, struct root *root) {
  DWORD got = 0;
  if (!GetOverlappedResult(root->folder, &root->work, &got, FALSE)) {
    if (GetLastError() != ERROR_NOTIFY_ENUM_DIR) return false;
    got = 0;
  }
  int code = got == 0 ? say_note(index, ",\"lost\":true}") : say_changes(index, root, got);
  if (code != 0) ExitProcess(1);
  return listen_to(root);
}

int watch(const struct request *r) {
  static struct root roots[ROOTS];
  HANDLE signals[ROOTS];
  size_t order[ROOTS];
  struct texts paths;
  if (!want_texts(r, "roots", &paths) || paths.count == 0 || paths.count > ROOTS) return refuse("request", 0);
  for (size_t i = 0; i < paths.count; i++) {
    if (!open_root(&roots[i], paths.at[i])) return refuse_last();
    signals[i] = roots[i].work.hEvent;
    order[i] = i;
  }
  DWORD left = (DWORD)paths.count;
  texts_free(&paths);
  struct bytes ready = {0};
  say(&ready, "{\"ready\":true}");
  if (answer(&ready) != 0 || CreateThread(NULL, 0, until_input_ends, NULL, 0, NULL) == NULL) return 1;
  while (left > 0) {
    DWORD which = WaitForMultipleObjects(left, signals, FALSE, INFINITE);
    if (which >= left) return refuse_last();
    if (tell(order[which], &roots[order[which]])) continue;
    if (say_note(order[which], ",\"gone\":true}") != 0) return 1;
    (void)CloseHandle(roots[order[which]].folder);
    left--;
    signals[which] = signals[left];
    order[which] = order[left];
  }
  return 0;
}
