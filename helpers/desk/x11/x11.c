#include "x11.h"

#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

enum {
  /* A server that does not answer has gone. */
  ANSWER_MS = 2000,
  /* The picture of a screen of 8192 by 8192. */
  ANSWER_MAX = 8192 * 8192 * 4 + 64,
  ERROR = 0,
  REPLY = 1,
  BUTTON_PRESS = 4,
  EXPOSE = 12,
  VISIBILITY = 15,
  MAPPING = 34,
  GENERIC = 35
};

uint16_t get16(const unsigned char *at) { return (uint16_t)(at[0] | at[1] << 8); }
uint32_t get32(const unsigned char *at) { return get16(at) | (uint32_t)get16(at + 2) << 16; }

void request_start(struct request *r, uint8_t opcode, uint8_t second) {
  r->len = 0;
  put8(r, opcode);
  put8(r, second);
  put16(r, 0);
}

void put8(struct request *r, uint8_t value) {
  if (r->len < sizeof r->data) r->data[r->len++] = value;
}
void put16(struct request *r, uint32_t value) {
  put8(r, (uint8_t)value);
  put8(r, (uint8_t)(value >> 8));
}
void put32(struct request *r, uint32_t value) {
  put16(r, value);
  put16(r, value >> 16);
}
void put_text(struct request *r, const char *text, size_t len) {
  for (size_t i = 0; i < len; i++) put8(r, (uint8_t)text[i]);
}

bool x11_send(struct x11 *x, struct request *r) {
  while (r->len % 4 != 0) put8(r, 0);
  r->data[2] = (unsigned char)(r->len / 4);
  r->data[3] = (unsigned char)(r->len / 4 >> 8);
  if (x->lost || r->len >= sizeof r->data ||
      !socket_write(x->s, r->data, r->len, now_ms() + ANSWER_MS)) {
    x->lost = true;
    return false;
  }
  x->sent++;
  return true;
}

/* The length of the first message that is complete, or 0. */
static size_t first(struct x11 *x) {
  if (x->in.len < EVENT_SIZE) return 0;
  unsigned kind = x->in.data[0] & 0x7f;
  uint64_t len = EVENT_SIZE;
  if (kind == REPLY || kind == GENERIC) len += (uint64_t)get32(x->in.data + 4) * 4;
  if (len > ANSWER_MAX) x->lost = true;
  return x->lost || x->in.len < len ? 0 : (size_t)len;
}

static void event(struct x11 *x, const unsigned char *e) {
  unsigned kind = e[0] & 0x7f;
  if (kind == MAPPING) x->keyboard_changed = true;
  else if (kind == EXPOSE) x->sign_exposed = true;
  else if (kind == VISIBILITY) x->sign_covered = e[8] != 0;
  else if (x->randr != 0 && kind == x->randr_event) x->displays_changed = true;
  /* An event that another program sent says nothing about a person. */
  else if (e[0] == BUTTON_PRESS && x->stop != 0 && get32(e + 12) == x->stop) x->stop_pressed = true;
}

/* Takes what has come. False: the server has gone. */
static bool receive(struct x11 *x, int64_t deadline) {
  unsigned char part[65536];
  long got = socket_read(x->s, part, sizeof part, deadline);
  if (got <= 0 || !bytes_add(&x->in, part, (size_t)got, ANSWER_MAX + sizeof part)) x->lost = true;
  return !x->lost;
}

void x11_events(struct x11 *x) {
  struct pollfd p = {x->s, POLLIN, 0};
  while (!x->lost && poll(&p, 1, 0) > 0)
    if (!receive(x, now_ms() + ANSWER_MS)) return;
  size_t len;
  while ((len = first(x)) > 0) {
    /* No answer is open here, so this is an event, or an error that nobody waits for. */
    if (x->in.data[0] != ERROR && x->in.data[0] != REPLY) event(x, x->in.data);
    bytes_drop(&x->in, len);
  }
}

bool x11_ask(struct x11 *x, struct request *r, struct bytes *answer) {
  answer->len = 0;
  if (!x11_send(x, r)) return false;
  uint16_t mine = x->sent;
  int64_t deadline = now_ms() + ANSWER_MS;
  for (;;) {
    size_t len = first(x);
    if (len == 0) {
      if (x->lost || !receive(x, deadline)) return false;
      continue;
    }
    unsigned kind = x->in.data[0];
    bool here = (kind == REPLY || kind == ERROR) && get16(x->in.data + 2) == mine;
    if (kind != REPLY && kind != ERROR) event(x, x->in.data);
    bool good = !here || kind == ERROR || bytes_add(answer, x->in.data, len, ANSWER_MAX);
    bytes_drop(&x->in, len);
    if (here || !good) return good && kind == REPLY;
  }
}

bool x11_sync(struct x11 *x) {
  struct request r;
  struct bytes answer = {0};
  request_start(&r, 43, 0); /* GetInputFocus */
  bool good = x11_ask(x, &r, &answer);
  bytes_free(&answer);
  return good;
}

uint32_t x11_id(struct x11 *x) {
  uint32_t id = x->next_id;
  x->next_id += x->id_step;
  return x->id_base | (id & x->id_mask);
}

static uint8_t extension(struct x11 *x, const char *name, uint8_t *first_event) {
  struct request r;
  struct bytes answer = {0};
  uint8_t major = 0;
  request_start(&r, 98, 0); /* QueryExtension */
  put16(&r, (uint32_t)strlen(name));
  put16(&r, 0);
  put_text(&r, name, strlen(name));
  if (x11_ask(x, &r, &answer) && answer.data[8] == 1) {
    major = answer.data[9];
    if (first_event != NULL) *first_event = answer.data[10];
  }
  bytes_free(&answer);
  return major;
}

/* The answer to the first message: the root window and how a pixel looks. */
static bool setup(struct x11 *x, const unsigned char *b, size_t len) {
  if (len < 32) return false;
  size_t vendor = (get16(b + 16) + 3u) / 4 * 4;
  size_t formats = b[21];
  size_t screen = 32 + vendor + formats * 8;
  if (b[20] == 0 || len < screen + 40) return false;
  const unsigned char *s = b + screen;
  x->id_base = get32(b + 4);
  x->id_mask = get32(b + 8);
  x->id_step = x->id_mask & (~x->id_mask + 1);
  x->next_id = x->id_step;
  x->min_key = b[26];
  x->max_key = b[27];
  x->root = get32(s);
  x->white = get32(s + 8);
  x->black = get32(s + 12);
  x->width = get16(s + 20);
  x->height = get16(s + 22);
  x->visual = get32(s + 32);
  x->depth = s[38];
  bool wide = false;
  for (size_t i = 0; i < formats; i++) {
    const unsigned char *f = b + 32 + vendor + i * 8;
    if (f[0] == x->depth) wide = f[1] == 32 && f[2] == 32;
  }
  size_t at = 40;
  for (size_t d = 0; d < s[39] && len >= screen + at + 8; d++) {
    size_t visuals = get16(s + at + 2);
    for (size_t v = 0; v < visuals && len >= screen + at + 8 + (v + 1) * 24; v++) {
      const unsigned char *one = s + at + 8 + v * 24;
      if (get32(one) == x->visual)
        x->plain_pixels = wide && b[22] == 0 && one[4] == 4 && get32(one + 8) == 0xff0000 &&
                          get32(one + 12) == 0xff00 && get32(one + 16) == 0xff;
    }
    at += 8 + visuals * 24;
  }
  return true;
}

static bool number_of(const char *display, char out[8]) {
  if (strncmp(display, "unix:", 5) == 0) display += 4;
  if (*display++ != ':') return false;
  size_t len = strspn(display, "0123456789");
  if (len == 0 || len > 5) return false;
  memcpy(out, display, len);
  out[len] = '\0';
  display += len;
  if (*display == '.') display += 1 + strspn(display + 1, "0123456789");
  return *display == '\0';
}

bool x11_open(struct x11 *x, const char *display, const char *authority) {
  static const char NAME[] = "MIT-MAGIC-COOKIE-1";
  struct bytes cookie = {0};
  struct request r = {0};
  char number[8];
  char path[64];
  int64_t deadline = now_ms() + ANSWER_MS;
  memset(x, 0, sizeof *x);
  x->s = NO_SOCKET;
  if (!number_of(display, number)) return false;
  (void)snprintf(path, sizeof path, "/tmp/.X11-unix/X%s", number);
  x->s = connect_path(path, deadline);
  if (x->s == NO_SOCKET) return false;
  bool known = authority != NULL && cookie_for(authority, number, &cookie);
  put8(&r, 'l');
  put8(&r, 0);
  put16(&r, 11);
  put16(&r, 0);
  put16(&r, known ? (uint32_t)sizeof NAME - 1 : 0);
  put16(&r, (uint32_t)cookie.len);
  put16(&r, 0);
  if (known) {
    put_text(&r, NAME, sizeof NAME - 1);
    put16(&r, 0);
    for (size_t i = 0; i < cookie.len; i++) put8(&r, cookie.data[i]);
    while (r.len % 4 != 0) put8(&r, 0);
  }
  bool good = r.len < sizeof r.data && socket_write(x->s, r.data, r.len, deadline);
  bytes_free(&cookie);
  wipe(&r, sizeof r);
  size_t whole = 8;
  while (good && x->in.len < whole) {
    good = receive(x, deadline);
    if (good && x->in.len >= 8) whole = 8 + (size_t)get16(x->in.data + 6) * 4;
  }
  good = good && x->in.data[0] == 1 && setup(x, x->in.data + 8, whole - 8);
  if (!good) return false;
  bytes_drop(&x->in, whole);
  x->xtest = extension(x, "XTEST", NULL);
  x->randr = extension(x, "RANDR", &x->randr_event);
  x->shape = extension(x, "SHAPE", NULL);
  x->saver = extension(x, "MIT-SCREEN-SAVER", NULL);
  return !x->lost;
}

void x11_close(struct x11 *x) {
  close_socket(x->s);
  bytes_free(&x->in);
  x->s = NO_SOCKET;
  x->lost = true;
}
