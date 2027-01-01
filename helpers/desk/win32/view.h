/* The session of a person at a screen of Windows. */
#ifndef KODA_DESK_WIN32_VIEW_H
#define KODA_DESK_WIN32_VIEW_H

#include <winsock2.h>
#include <windows.h>

#include "../view.h"
#include "../words.h"

enum { HELD_MAX = 12, BUTTONS_KNOWN = 3 };

struct view {
  /** Hears of the screens and of the end of the session. Nobody sees it. */
  HWND ear;
  bool lost;
  bool stop_pressed;
  bool displays_changed;
  /** Whether input and pictures reached the desktop of the person at the last look. */
  bool reachable;
  int64_t looked_at;
  /** The two windows of the sign: the words, which every click goes through, and the Stop. */
  HWND words;
  HWND stop;
  HFONT font;
  wchar_t says[AGENT_SHOWN + ACTION_SHOWN + 60];
  size_t who;
  wchar_t stop_says[16];
  int64_t raised_at;
  /** What this program pressed and did not let go. */
  uint32_t held[HELD_MAX];
  bool pressed[BUTTONS_KNOWN + 1];
};

/** False: nobody is logged in here, or the screen is locked. */
bool view_open(struct view *v);
void view_close(struct view *v);

/** Where a session of this user stands. */
enum presence { NOBODY, LOCKED, PRESENT };
/** Of this process: its desktop is the one that a person sees now. */
enum presence presence_here(void);
/** Of any session of this user. It answers in session 0 too, where no desktop is. */
enum presence presence_of_user(void);

/** Handles of the pipe or of the standard streams. A thread reads, because a stream cannot be waited for. */
struct peer {
  HANDLE in;
  HANDLE out;
  /** There is something to read, or the other side has gone. */
  HANDLE given;
  /** All of it was read. */
  HANDLE taken;
  HANDLE thread;
  volatile bool closing;
  long len;
  size_t at;
  unsigned char part[16384];
};
bool peer_open(struct peer *p, HANDLE in, HANDLE out);
void peer_close(struct peer *p);

/** The pipe that the bridge of this start waits at. `INVALID_HANDLE_VALUE`: there is none, or it is no bridge. */
HANDLE bridge_join(const char *name);
/** Makes the pipe, waits for `join` and carries everything until one side ends. The exit code. */
int bridge_run(const char *name);
/** The user of this process as `S-1-5-…`. */
bool own_sid(char *into, size_t room);

/** Cares for the sign: it stays in front of what opened after it. */
void sign_care(struct view *v);
bool sign_classes(HINSTANCE here, WNDPROC stop);

#endif
