#include <stdio.h>
#include <string.h>

#include "desk.h"
#include "words.h"

enum { TELL_MS = 30000, AWAKE_MS = 1000 };
static const char *const OUTCOMES[] = {
    [FAILED] = "computer.driver_failed",
    [SELF] = "computer.self_target",
    [UNSUPPORTED] = "computer.unsupported",
    [ELEVATED] = "computer.target_elevated",
};

static void tell(struct desk *d, const void *from, size_t len) {
  if (!d->gone && !peer_write(d->peer, from, len, now_ms() + TELL_MS)) d->gone = true;
}
void desk_say(struct desk *d, const char *text) { tell(d, text, strlen(text)); }

bool desk_may_go_on(const struct desk *d) {
  return !d->gone && !d->stopped && !desk_ended && !view_lost(d->view) && d->releases == 0;
}

static size_t line_end(const struct desk *d, size_t from) {
  const unsigned char *at = from < d->heard.len ? d->heard.data + from : NULL;
  const unsigned char *end = at == NULL ? NULL : memchr(at, '\n', d->heard.len - from);
  return end == NULL ? 0 : (size_t)(end - d->heard.data) + 1;
}

static bool is_release(struct span line) {
  struct span op;
  return json_valid(line) && json_member(line, "op", &op) == JSON_FOUND && json_is(op, "releaseAll");
}

/* A release does not wait behind a long text. */
static void look_ahead(struct desk *d) {
  size_t end;
  while ((end = line_end(d, d->scanned)) > 0) {
    struct span line = {(const char *)d->heard.data + d->scanned, end - d->scanned - 1};
    if (is_release(line)) d->releases++;
    d->scanned = end;
  }
}

static void hear(struct desk *d) {
  unsigned char part[4096];
  long got = peer_read(d->peer, part, sizeof part);
  if (got <= 0 || !bytes_add(&d->heard, part, (size_t)got, 2 * LINE_MAX_BYTES)) d->gone = true;
  wipe(part, sizeof part);
  look_ahead(d);
}

/* One look at the screen and the peer, after at most `ms`. */
static void look(struct desk *d, int64_t ms) {
  struct news now = {false, false, false};
  view_wait(d->view, d->peer, ms > AWAKE_MS ? AWAKE_MS : ms < 0 ? 0 : ms, &now);
  if (now.peer) hear(d);
  if (view_lost(d->view)) return;
  /* What runs ends by itself. Everything goes up before the peer hears of it. */
  if (now.stop && !d->stopped) {
    d->stopped = true;
    release_all(d);
    desk_say(d, "{\"event\":\"stopped\"}\n");
  }
  if (now.displays) desk_say(d, "{\"event\":\"displays\"}\n");
}

bool desk_wait(struct desk *d, int64_t ms) {
  int64_t until = now_ms() + ms;
  do look(d, until - now_ms());
  while (desk_may_go_on(d) && now_ms() < until);
  return desk_may_go_on(d);
}

static void answer(struct desk *d, int64_t id, const char *value) {
  char text[256];
  (void)snprintf(text, sizeof text, "{\"id\":%lld,\"ok\":true,\"value\":%s}\n", (long long)id, value);
  desk_say(d, text);
}

static void refuse(struct desk *d, int64_t id, enum outcome why) {
  char text[128];
  (void)snprintf(text, sizeof text, "{\"id\":%lld,\"ok\":false,\"code\":\"%s\"}\n", (long long)id,
                 OUTCOMES[why]);
  desk_say(d, text);
}

static void displays(struct desk *d, int64_t id) {
  struct screen all[SCREENS_MAX];
  struct bytes text = {0};
  char one[256];
  char scale[24] = "";
  size_t count = view_screens(d->view, all);
  (void)snprintf(one, sizeof one, "{\"id\":%lld,\"ok\":true,\"value\":[", (long long)id);
  bool good = count > 0 && bytes_text(&text, one, LINE_MAX_BYTES);
  for (size_t i = 0; good && i < count; i++) {
    const struct screen *s = &all[i];
    /* A Core that is older than this program knows of no scale, and needs none where it is 1. */
    if (s->scale_percent != 100)
      (void)snprintf(scale, sizeof scale, ",\"scale\":%u.%02u", (unsigned)(s->scale_percent / 100),
                     (unsigned)(s->scale_percent % 100));
    (void)snprintf(
        one, sizeof one,
        "%s{\"name\":\"%s\",\"primary\":%s,\"x\":%d,\"y\":%d,\"width\":%u,\"height\":%u%s}",
        i > 0 ? "," : "", s->name, s->primary ? "true" : "false", (int)s->x, (int)s->y,
        (unsigned)s->width, (unsigned)s->height, s->scale_percent != 100 ? scale : "");
    good = bytes_text(&text, one, LINE_MAX_BYTES);
  }
  if (good && bytes_text(&text, "]}\n", LINE_MAX_BYTES)) tell(d, text.data, text.len);
  else refuse(d, id, FAILED);
  bytes_free(&text);
}

/* The screen that `display` names. */
static bool chosen(struct desk *d, struct span line, struct screen *out) {
  struct screen all[SCREENS_MAX];
  struct span name;
  if (json_member(line, "display", &name) != JSON_FOUND) return false;
  for (size_t i = 0, count = view_screens(d->view, all); i < count; i++)
    if (json_is(name, all[i].name)) {
      *out = all[i];
      return true;
    }
  return false;
}

/* The picture follows the line that gives its length. */
static void capture(struct desk *d, struct span line, int64_t id) {
  struct screen s;
  struct bytes file = {0};
  char value[64];
  enum outcome done = chosen(d, line, &s) ? view_picture(d->view, &s, &file) : FAILED;
  if (done == DONE) {
    (void)snprintf(value, sizeof value, "{\"bytes\":%lu}", (unsigned long)file.len);
    answer(d, id, value);
    tell(d, file.data, file.len);
  } else {
    refuse(d, id, done);
  }
  bytes_free(&file);
}

static void show(struct desk *d, struct span line, int64_t id) {
  struct screen s;
  struct span agent;
  struct span locale;
  struct bytes name = {0};
  bool good = chosen(d, line, &s) && json_member(line, "agent", &agent) == JSON_FOUND &&
              json_is_string(agent) && json_text(agent, &name, 2048) &&
              json_member(line, "locale", &locale) == JSON_FOUND;
  d->portuguese = good && json_is(locale, "pt-BR");
  good = good && sign_show(d->view, &s, (const char *)name.data, d->portuguese);
  bytes_free(&name);
  if (good) answer(d, id, "null");
  else refuse(d, id, FAILED);
}

/* How long ago it was. The clock of the peer can be another one. */
static void ago(char *out, size_t room, int64_t at) {
  if (at < 0) (void)snprintf(out, room, "null");
  else (void)snprintf(out, room, "%lld", (long long)(now_ms() - at));
}

static void state(struct desk *d, int64_t id, bool all) {
  char value[160];
  char own[24];
  char person[24];
  char at[48] = "null";
  int32_t x;
  int32_t y;
  person_look(d);
  if (view_pointer(d->view, &x, &y)) (void)snprintf(at, sizeof at, "{\"x\":%d,\"y\":%d}", (int)x, (int)y);
  ago(own, sizeof own, d->injected_at);
  ago(person, sizeof person, d->person_at);
  (void)snprintf(value, sizeof value, "{\"cursor\":%s,\"injectedAgoMs\":%s,\"personAgoMs\":%s}", at,
                 own, person);
  answer(d, id, all ? value : at);
}

static void permissions(struct desk *d, int64_t id) {
  char value[96];
  (void)snprintf(value, sizeof value, "{\"screen\":\"%s\",\"accessibility\":\"%s\"}",
                 view_permission(d->view, true), view_permission(d->view, false));
  answer(d, id, value);
}

static void handle(struct desk *d, struct span line) {
  struct span name;
  struct span op;
  int64_t id;
  if (!json_valid(line) || json_member(line, "id", &name) != JSON_FOUND ||
      !json_integer(name, &id) || id < 1 || json_member(line, "op", &op) != JSON_FOUND) {
    /* Whoever says this is not Koda, or not this version of it. */
    d->gone = true;
    return;
  }
  if (json_is(op, "releaseAll")) {
    release_all(d);
    if (d->releases > 0) d->releases--;
    answer(d, id, "null");
  } else if (json_is(op, "open")) {
    d->stopped = false;
    release_all(d);
    if (!view_moves(d->view)) refuse(d, id, UNSUPPORTED);
    else answer(d, id, "{}");
  } else if (json_is(op, "displays")) {
    displays(d, id);
  } else if (json_is(op, "capture")) {
    capture(d, line, id);
  } else if (json_is(op, "show")) {
    show(d, line, id);
  } else if (json_is(op, "say")) {
    if (json_member(line, "action", &name) == JSON_FOUND)
      sign_say(d->view, words_action(name, d->portuguese));
    answer(d, id, "null");
  } else if (json_is(op, "hide")) {
    sign_hide(d->view);
    answer(d, id, "null");
  } else if (json_is(op, "cursor")) {
    state(d, id, false);
  } else if (json_is(op, "activity")) {
    state(d, id, true);
  } else if (json_is(op, "permissions")) {
    permissions(d, id);
  } else if (json_is(op, "ask")) {
    bool screen = json_member(line, "permission", &name) == JSON_FOUND && json_is(name, "screen");
    view_ask(d->view, screen);
    answer(d, id, "null");
  } else if (json_is(op, "selfTest")) {
    answer(d, id, pointer_test(d) ? "true" : "false");
  } else {
    enum outcome done = !view_moves(d->view)   ? UNSUPPORTED
                        : !desk_may_go_on(d) ? FAILED
                                             : act(d, line, op);
    if (done == DONE) answer(d, id, "null");
    else refuse(d, id, done);
  }
}

static void run(struct desk *d) {
  view_watch(d->view);
  /* An answer of the system can have come together with an event. */
  look(d, 0);
  while (!d->gone && !desk_ended && !view_lost(d->view)) {
    size_t end = line_end(d, 0);
    if (end == 0) {
      if (d->heard.len > LINE_MAX_BYTES) break;
      look(d, AWAKE_MS);
      continue;
    }
    struct bytes line = {0};
    if (!bytes_add(&line, d->heard.data, end - 1, 2 * LINE_MAX_BYTES)) break;
    bytes_drop(&d->heard, end);
    d->scanned -= end;
    handle(d, (struct span){(const char *)line.data, line.len});
    bytes_free(&line);
  }
  release_all(d);
  sign_hide(d->view);
}

bool serve(struct view *v, struct peer *p) {
  struct desk d;
  memset(&d, 0, sizeof d);
  d.view = v;
  d.peer = p;
  d.injected_at = d.person_at = -1;
  char hello[64];
  (void)snprintf(hello, sizeof hello, "{\"event\":\"%s\",\"protocol\":1}\n", v == NULL ? view_none() : "ready");
  desk_say(&d, hello);
  if (v != NULL) run(&d);
  bytes_free(&d.heard);
  return v != NULL;
}
