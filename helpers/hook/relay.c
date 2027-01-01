#include "relay.h"

#include <stdio.h>
#include <string.h>

#include "../common/json.h"

enum { DELIVERY = 10000, REPLY = BRIDGE_ANSWER + 256, ID_UNITS = 128 };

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
  const char *word = NULL;
  if (all_input(&body) && bridge_send(b, "/pre-tool-use", &body, &answer)) word = answered(&answer);
  bytes_free(&body);
  bytes_free(&answer);
  return word != NULL ? decision(word) : relay_deny();
}

struct call {
  bool has_id;
  struct span id;
};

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

static bool carry(const struct bridge *b, const unsigned char *line, size_t len) {
  struct bytes body = {0};
  struct bytes answer = {0};
  struct bytes out = {0};
  struct call call;
  bool good = parse_call((struct span){(const char *)line, len}, &call) &&
              bytes_add(&body, line, len, BRIDGE_REQUEST) && bridge_send(b, "/mcp", &body, &answer);
  if (good && (call.has_id || answer.len > 0))
    good = reply(&call, &answer, &out) && output_write(out.data, out.len, now_ms() + DELIVERY);
  bytes_free(&body);
  bytes_free(&answer);
  bytes_free(&out);
  return good;
}

/* Carries the whole lines of `held` and keeps the rest. */
static bool lines(const struct bridge *b, struct bytes *held) {
  size_t from = 0;
  bool good = true;
  while (good && from < held->len) {
    const unsigned char *end = memchr(held->data + from, '\n', held->len - from);
    if (end == NULL) break;
    size_t len = (size_t)(end - held->data) - from;
    if (len > BRIDGE_REQUEST) return false;
    if (len > 0) good = carry(b, held->data + from, len);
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
  good = good && got == 0 && (held.len == 0 || carry(b, held.data, held.len));
  bytes_free(&held);
  return good ? 0 : 1;
}
