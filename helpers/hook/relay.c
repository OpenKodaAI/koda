#include "relay.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "../common/json.h"

/* More calls than `TOGETHER` wait until one has ended. */
enum { DELIVERY = 10000, REPLY = BRIDGE_ANSWER + 256, ID_UNITS = 128, TOGETHER = 256 };

static int decision(const char *word) {
  char text[128];
  int len = snprintf(text, sizeof text,
                     "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\","
                     "\"permissionDecision\":\"%s\"}}\n",
                     word);
  return output_write(text, (size_t)len, now_ms() + DELIVERY) ? 0 : 2;
}

int relay_deny(void) { return decision("deny"); }

static bool all_input(struct bytes *into) {
  unsigned char part[8192];
  long got;
  while ((got = input_read(part, sizeof part)) > 0)
    if (!bytes_add(into, part, (size_t)got, BRIDGE_REQUEST)) return false;
  return got == 0 && into->len > 0;
}

/* The answer's own word, so nothing else that it holds reaches the program that asked. */
static const char *answered(const struct bytes *answer) {
  static const char *const words[] = {"allow", "deny", "ask"};
  struct span text = {(const char *)answer->data, answer->len};
  struct span output;
  struct span value;
  if (!json_valid(text) || json_member(text, "hookSpecificOutput", &output) != JSON_FOUND ||
      json_member(output, "hookEventName", &value) != JSON_FOUND || !json_is(value, "PreToolUse") ||
      json_member(output, "permissionDecision", &value) != JSON_FOUND)
    return NULL;
  for (size_t i = 0; i < sizeof words / sizeof words[0]; i++)
    if (json_is(value, words[i])) return words[i];
  return NULL;
}

int relay_hook(const struct bridge *b) {
  struct bytes body = {0};
  struct bytes answer = {0};
  struct line own = {NO_SOCKET, false};
  const char *word = NULL;
  if (all_input(&body) && bridge_send(b, "/pre-tool-use", &body, &answer, &own)) word = answered(&answer);
  bytes_free(&body);
  bytes_free(&answer);
  return word != NULL ? decision(word) : relay_deny();
}

struct call {
  bool has_id;
  struct span id;
  const struct bridge *through;
  struct bytes body;
  struct line own;
  struct call *next;
};

/* The calls on their way. `ASIDE_CALLS` guards the list and the count. */
static struct call *open_calls;
static size_t open_count;

static bool version(struct span object) {
  struct span value;
  return json_member(object, "jsonrpc", &value) == JSON_FOUND && json_is(value, "2.0");
}

static bool rpc_id(struct span value) {
  return json_is_string(value) ? json_length(value) <= ID_UNITS : json_is_integer(value);
}

static bool parse_call(struct span text, struct call *to) {
  struct span value;
  if (!json_valid(text) || !version(text) || json_member(text, "method", &value) != JSON_FOUND ||
      !json_is_string(value))
    return false;
  enum json_found id = json_member(text, "id", &to->id);
  to->has_id = id == JSON_FOUND;
  return id == JSON_ABSENT || (id == JSON_FOUND && rpc_id(to->id));
}

static bool add(struct bytes *out, const char *name, struct span value) {
  return bytes_text(out, name, REPLY) && json_compact(value, out, REPLY);
}

static bool add_error(struct bytes *out, struct span error) {
  struct span value;
  if (json_member(error, "code", &value) != JSON_FOUND || !json_is_integer(value) ||
      !add(out, ",\"error\":{\"code\":", value))
    return false;
  if (json_member(error, "message", &value) != JSON_FOUND || !json_is_string(value) ||
      !add(out, ",\"message\":", value))
    return false;
  enum json_found data = json_member(error, "data", &value);
  if (data == JSON_WRONG || (data == JSON_FOUND && !add(out, ",\"data\":", value))) return false;
  return bytes_text(out, "}", REPLY);
}

/* Writes the known members of the reply on one line. It must answer this very call. */
static bool reply(const struct call *call, const struct bytes *answer, struct bytes *out) {
  struct span text = {(const char *)answer->data, answer->len};
  struct span id;
  struct span result;
  struct span error;
  if (!call->has_id || !json_valid(text) || !version(text) ||
      json_member(text, "id", &id) != JSON_FOUND || !rpc_id(id) || !json_same(id, call->id))
    return false;
  enum json_found good = json_member(text, "result", &result);
  enum json_found bad = json_member(text, "error", &error);
  if (good == JSON_WRONG || bad == JSON_WRONG || good == bad) return false;
  return bytes_text(out, "{\"jsonrpc\":\"2.0\"", REPLY) && add(out, ",\"id\":", id) &&
         (good == JSON_FOUND ? add(out, ",\"result\":", result) : add_error(out, error)) &&
         bytes_text(out, "}\n", REPLY);
}

/* What a call gets that the bridge did not answer, so the program stays for the next one. */
static bool unanswered(const struct call *call, struct bytes *out) {
  return bytes_text(out, "{\"jsonrpc\":\"2.0\"", REPLY) && add(out, ",\"id\":", call->id) &&
         bytes_text(out,
                    ",\"error\":{\"code\":-32603,\"message\":\"runtime.hook_unreachable\"}}\n",
                    REPLY);
}

static void forget(struct call *call) {
  aside_take(ASIDE_CALLS);
  struct call **at = &open_calls;
  while (*at != call) at = &(*at)->next;
  *at = call->next;
  open_count--;
  aside_wake();
  aside_give(ASIDE_CALLS);
  bytes_free(&call->body);
  free(call);
}

/* Carries one call on its own thread. Only an output that nobody takes ends the program. */
static void carry(void *given) {
  struct call *call = given;
  struct bytes answer = {0};
  struct bytes out = {0};
  bool good = bridge_send(call->through, "/mcp", &call->body, &answer, &call->own);
  /* The CLI expects nothing for a notice, and nothing for a call that it gave up. */
  if (call->has_id && !line_was_cut(&call->own)) {
    if (!good || !reply(call, &answer, &out)) {
      bytes_drop(&out, out.len);
      good = unanswered(call, &out);
    }
    aside_take(ASIDE_OUTPUT);
    if (!good || !output_write(out.data, out.len, now_ms() + DELIVERY)) aside_leave(1);
    aside_give(ASIDE_OUTPUT);
  }
  bytes_free(&answer);
  bytes_free(&out);
  forget(call);
}

/* `notifications/cancelled` is for this program: the call that it names ends here. */
static bool gives_up(const struct call *call, struct span text) {
  struct span value;
  struct span id;
  if (call->has_id || json_member(text, "method", &value) != JSON_FOUND ||
      !json_is(value, "notifications/cancelled"))
    return false;
  if (json_member(text, "params", &value) == JSON_FOUND &&
      json_member(value, "requestId", &id) == JSON_FOUND && rpc_id(id)) {
    aside_take(ASIDE_CALLS);
    for (struct call *c = open_calls; c != NULL; c = c->next)
      if (c->has_id && json_same(c->id, id)) line_cut(&c->own);
    aside_give(ASIDE_CALLS);
  }
  return true;
}

static void open_call(struct call *call) {
  aside_take(ASIDE_CALLS);
  while (open_count >= TOGETHER) aside_wait();
  call->next = open_calls;
  open_calls = call;
  open_count++;
  aside_give(ASIDE_CALLS);
  /* Without a thread the call holds the reader back, and is carried all the same. */
  if (!aside_run(carry, call)) carry(call);
}

/* False for a line that is no call: no answer could match it. */
static bool take_line(const struct bridge *b, const unsigned char *at, size_t len) {
  struct call *call = calloc(1, sizeof *call);
  if (call == NULL) return false;
  call->through = b;
  call->own.to = NO_SOCKET;
  struct span text = {NULL, 0};
  bool good = bytes_add(&call->body, at, len, BRIDGE_REQUEST);
  if (good) text = (struct span){(const char *)call->body.data, call->body.len};
  good = good && parse_call(text, call);
  if (good && !gives_up(call, text)) {
    open_call(call);
    return true;
  }
  bytes_free(&call->body);
  free(call);
  return good;
}

/* Starts the whole lines of `held` and keeps the rest. */
static bool lines(const struct bridge *b, struct bytes *held) {
  size_t from = 0;
  bool good = true;
  while (good && from < held->len) {
    const unsigned char *end = memchr(held->data + from, '\n', held->len - from);
    if (end == NULL) break;
    size_t len = (size_t)(end - held->data) - from;
    if (len > BRIDGE_REQUEST) return false;
    if (len > 0) good = take_line(b, held->data + from, len);
    from += len + 1;
  }
  bytes_drop(held, from);
  return good && held->len <= BRIDGE_REQUEST;
}

int relay_mcp(const struct bridge *b) {
  struct bytes held = {0};
  unsigned char part[8192];
  bool good = true;
  long got = 0;
  while (good && (got = input_read(part, sizeof part)) > 0)
    good = bytes_add(&held, part, (size_t)got, BRIDGE_REQUEST + sizeof part) && lines(b, &held);
  good = good && got == 0 && (held.len == 0 || take_line(b, held.data, held.len));
  bytes_free(&held);
  /* The other threads still use the key, so nothing is cleaned up under them. */
  if (!good) aside_leave(1);
  aside_take(ASIDE_CALLS);
  while (open_count > 0) aside_wait();
  aside_give(ASIDE_CALLS);
  return 0;
}
