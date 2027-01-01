#include "view.h"

#include <string.h>

#include "../../winsup/pipe.h"

/* One part at a time: the thread waits until the part before it was read. */
static DWORD WINAPI read_on(void *given) {
  struct peer *p = given;
  for (;;) {
    long got = p->closing ? -1 : pipe_read(p->in, p->part, sizeof p->part, INFINITE);
    p->len = got;
    p->at = 0;
    (void)SetEvent(p->given);
    if (got <= 0) return 0;
    (void)WaitForSingleObject(p->taken, INFINITE);
  }
}

bool peer_open(struct peer *p, HANDLE in, HANDLE out) {
  memset(p, 0, sizeof *p);
  p->in = in;
  p->out = out;
  p->given = CreateEventW(NULL, TRUE, FALSE, NULL);
  p->taken = CreateEventW(NULL, FALSE, FALSE, NULL);
  if (p->given != NULL && p->taken != NULL) p->thread = CreateThread(NULL, 0, read_on, p, 0, NULL);
  if (p->thread != NULL) return true;
  peer_close(p);
  return false;
}

void peer_close(struct peer *p) {
  p->closing = true;
  while (p->thread != NULL) {
    /* It can be on its way into the next read, so one cancel can come too early. */
    (void)CancelIoEx(p->in, NULL);
    (void)CancelSynchronousIo(p->thread);
    (void)SetEvent(p->taken);
    if (WaitForSingleObject(p->thread, 20) != WAIT_OBJECT_0) continue;
    (void)CloseHandle(p->thread);
    p->thread = NULL;
  }
  if (p->given != NULL) (void)CloseHandle(p->given);
  if (p->taken != NULL) (void)CloseHandle(p->taken);
  p->given = p->taken = NULL;
}

long peer_read(struct peer *p, void *into, size_t len) {
  if (WaitForSingleObject(p->given, 0) != WAIT_OBJECT_0 || p->len <= 0) return -1;
  size_t here = (size_t)p->len - p->at;
  if (here > len) here = len;
  memcpy(into, p->part + p->at, here);
  p->at += here;
  if (p->at == (size_t)p->len) {
    (void)ResetEvent(p->given);
    (void)SetEvent(p->taken);
  }
  return (long)here;
}

bool peer_write(struct peer *p, const void *from, size_t len, int64_t deadline) {
  int64_t left = deadline - now_ms();
  return left > 0 && pipe_write(p->out, from, len, left > MAXLONG ? MAXLONG : (DWORD)left);
}
