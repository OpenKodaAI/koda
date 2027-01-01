#include <stdlib.h>
#include <string.h>

#include "desk.h"
#include "words.h"

/* A program sees a press before its end. */
enum { STEP_MS = 10, DRAG_STEPS = 12, DRAG_MS = 8, ARRIVE_TRIES = 10 };
enum { CLOSE_BY = 2, OWN_MS = 100, NOTCHES_MAX = 100, CHORD_MAX = 6 };

static const char *const BUTTONS[] = {"left", "middle", "right"};

static void move(struct desk *d, int32_t x, int32_t y) {
  view_move(d->view, x, y);
  d->injected_at = now_ms();
}
static void button(struct desk *d, unsigned which, bool down, unsigned count) {
  view_button(d->view, which, down, count);
  d->injected_at = now_ms();
}
static void key(struct desk *d, uint32_t which, bool down) {
  view_press(d->view, which, down);
  d->injected_at = now_ms();
}

void person_look(struct desk *d) {
  int64_t idle = view_idle(d->view);
  int64_t at = now_ms() - idle;
  if (idle >= 0 && at > d->injected_at + OWN_MS && at > d->person_at) d->person_at = at;
}

static enum outcome go_to(struct desk *d, int32_t x, int32_t y) {
  int32_t before_x = 0;
  int32_t before_y = 0;
  int32_t now_x = 0;
  int32_t now_y = 0;
  if (sign_has(d->view, x, y)) return SELF;
  bool known = view_pointer(d->view, &before_x, &before_y);
  move(d, x, y);
  for (int i = 0; i < ARRIVE_TRIES; i++) {
    if (!view_pointer(d->view, &now_x, &now_y)) return FAILED;
    if (abs(now_x - x) <= CLOSE_BY && abs(now_y - y) <= CLOSE_BY) return view_target(d->view, false, x, y);
    if (!desk_wait(d, STEP_MS)) return FAILED;
  }
  /* The person moves it, or there is no such place. A click would land on what nobody chose. */
  if (!known || now_x != before_x || now_y != before_y) return FAILED;
  /* It never moved. Windows drops the input while a program with more rights is in front. */
  bool barred = view_target(d->view, false, now_x, now_y) == ELEVATED ||
                view_target(d->view, true, now_x, now_y) == ELEVATED;
  return barred ? ELEVATED : FAILED;
}

static bool number(struct span object, const char *name, int64_t *out) {
  struct span value;
  return json_member(object, name, &value) == JSON_FOUND && json_integer(value, out);
}

static bool place(struct span line, const char *name, int32_t *x, int32_t *y) {
  struct span at;
  int64_t a;
  int64_t b;
  if (json_member(line, name, &at) != JSON_FOUND || !number(at, "x", &a) || !number(at, "y", &b) ||
      a < INT16_MIN || a > INT16_MAX || b < INT16_MIN || b > INT16_MAX)
    return false;
  *x = (int32_t)a;
  *y = (int32_t)b;
  return true;
}

static unsigned button_of(struct span line) {
  struct span name;
  if (json_member(line, "button", &name) != JSON_FOUND) return 0;
  for (unsigned i = 0; i < 3; i++)
    if (json_is(name, BUTTONS[i])) return i + 1;
  return 0;
}

static enum outcome clicks(struct desk *d, unsigned which, int64_t count) {
  for (unsigned i = 1; i <= count; i++) {
    if (!desk_may_go_on(d)) return FAILED;
    button(d, which, true, i);
    (void)desk_wait(d, STEP_MS);
    button(d, which, false, i);
    (void)desk_wait(d, STEP_MS);
  }
  return DONE;
}

static enum outcome turns(struct desk *d, bool across, bool forward, int64_t count) {
  for (int64_t i = 0; i < count; i++) {
    if (!desk_may_go_on(d)) return FAILED;
    view_notch(d->view, across, forward);
    d->injected_at = now_ms();
    (void)desk_wait(d, STEP_MS);
  }
  return DONE;
}

static enum outcome drag(struct desk *d, int32_t from_x, int32_t from_y, int32_t x, int32_t y) {
  if (sign_has(d->view, x, y)) return SELF;
  enum outcome there = go_to(d, from_x, from_y);
  if (there != DONE) return there;
  button(d, 1, true, 1);
  for (int i = 1; i <= DRAG_STEPS && desk_wait(d, DRAG_MS); i++)
    move(d, from_x + (x - from_x) * i / DRAG_STEPS, from_y + (y - from_y) * i / DRAG_STEPS);
  button(d, 1, false, 1);
  return desk_may_go_on(d) ? DONE : FAILED;
}

/* The unit of a scroll is 120 for each notch (R4540). */
static int64_t notches(int64_t distance) {
  int64_t size = (llabs(distance) + 60) / 120;
  return distance == 0 ? 0 : size < 1 ? 1 : size > NOTCHES_MAX ? NOTCHES_MAX : size;
}

static enum outcome type(struct desk *d, struct span line) {
  struct span value;
  struct bytes text = {0};
  int64_t pause;
  enum outcome result = DONE;
  if (json_member(line, "text", &value) != JSON_FOUND || !json_is_string(value) ||
      !number(line, "delayMs", &pause) || pause < 0 || pause > 50 ||
      !json_text(value, &text, LINE_MAX_BYTES)) {
    bytes_free(&text);
    return FAILED;
  }
  const unsigned char *at = text.data;
  for (bool first = true; result == DONE && *at != 0; first = false) {
    if (!desk_wait(d, first ? 0 : pause)) result = FAILED;
    if (result == DONE) result = view_target(d->view, true, 0, 0);
    if (result != DONE) break;
    uint32_t point = next_point(&at);
    if (point == '\r' && *at == '\n') continue;
    result = view_character(d, point == '\r' ? '\n' : point);
    d->injected_at = now_ms();
  }
  bytes_free(&text);
  return result;
}

static enum outcome chord(struct desk *d, struct span line) {
  struct span names;
  struct span one;
  struct press down[CHORD_MAX + 1];
  size_t count = 0;
  size_t from = 0;
  if (json_member(line, "chord", &names) != JSON_FOUND) return FAILED;
  while (json_item(names, &from, &one) == JSON_FOUND) {
    struct bytes name = {0};
    bool good = count < CHORD_MAX && json_is_string(one) && json_text(one, &name, 40);
    good = good && view_key(d->view, (const char *)name.data, &down[count]);
    bytes_free(&name);
    if (!good) return view_lost(d->view) ? FAILED : UNSUPPORTED;
    count++;
  }
  if (count == 0) return UNSUPPORTED;
  struct press shift;
  if (down[count - 1].shift && view_key(d->view, "shift", &shift)) {
    down[count] = down[count - 1];
    down[count - 1] = shift;
    count++;
  }
  enum outcome may = view_target(d->view, true, 0, 0);
  if (may != DONE) return may;
  size_t held = 0;
  for (; held < count && desk_may_go_on(d); held++) key(d, down[held].key, true);
  bool whole = held == count && desk_wait(d, STEP_MS);
  while (held-- > 0) key(d, down[held].key, false);
  return whole && !view_lost(d->view) ? DONE : FAILED;
}

void release_all(struct desk *d) {
  if (view_lost(d->view) || !view_moves(d->view)) return;
  view_release(d->view);
  d->injected_at = now_ms();
}

/* It moves by one and back, because a move by nothing shows nothing (R4543). */
bool pointer_test(struct desk *d) {
  int32_t x;
  int32_t y;
  if (!view_moves(d->view) || !view_pointer(d->view, &x, &y)) return false;
  int32_t beside = x > 0 ? x - 1 : x + 1;
  int32_t now_x = x;
  int32_t now_y = y;
  move(d, beside, y);
  bool moved = false;
  /* A system can need a moment until it says where the pointer is. */
  for (int i = 0; i < ARRIVE_TRIES && !moved; i++) {
    moved = view_pointer(d->view, &now_x, &now_y) && now_x != x && abs(now_x - beside) < CLOSE_BY;
    if (!moved && !desk_wait(d, STEP_MS)) break;
  }
  move(d, x, y);
  return moved;
}

enum outcome act(struct desk *d, struct span line, struct span op) {
  int32_t x;
  int32_t y;
  int32_t to_x;
  int32_t to_y;
  int64_t count = 1;
  int64_t across;
  person_look(d);
  if (json_is(op, "type")) return type(d, line);
  if (json_is(op, "key")) return chord(d, line);
  if (json_is(op, "move")) return place(line, "to", &x, &y) ? go_to(d, x, y) : FAILED;
  if (json_is(op, "drag"))
    return place(line, "from", &x, &y) && place(line, "to", &to_x, &to_y)
               ? drag(d, x, y, to_x, to_y)
               : FAILED;
  if (!place(line, "at", &x, &y)) return FAILED;
  unsigned which = button_of(line);
  bool scroll = json_is(op, "scroll");
  bool click = json_is(op, "click");
  bool up = json_is(op, "up");
  if (scroll ? !number(line, "dx", &across) || !number(line, "dy", &count)
             : which == 0 || (click && (!number(line, "count", &count) || count < 1 || count > 3)))
    return FAILED;
  enum outcome there = go_to(d, x, y);
  /* It goes up where the pointer is, also when the place is refused. */
  if (up) button(d, which, false, 1);
  if (there != DONE || up) return there;
  if (click) return clicks(d, which, count);
  if (!scroll) {
    button(d, which, true, 1);
    return DONE;
  }
  enum outcome down = turns(d, false, count > 0, notches(count));
  return down == DONE ? turns(d, true, across > 0, notches(across)) : down;
}
