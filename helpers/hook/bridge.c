#include "bridge.h"

#include <stdio.h>
#include <string.h>

#include "../common/json.h"
#include "http.h"

enum { PATIENCE = 10000, SMALL = 1024 };

struct pair {
  unsigned char client[SHA256_SIZE];
  unsigned char server[SHA256_SIZE];
};

static bool name_char(char c) {
  return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' ||
         c == '-';
}

bool bridge_token(struct bridge *b, const char *text, size_t len) {
  size_t id = 0;
  while (id < len && name_char(text[id])) id++;
  if (id == 0 || id > BRIDGE_PROCESS_ID || id == len || text[id] != '.') return false;
  memcpy(b->process_id, text, id);
  b->process_id[id] = '\0';
  return base64url_read_32(text + id + 1, len - id - 1, b->key);
}

static void proof(const struct bridge *b, const struct pair *p, const char *role,
                  char out[SHA256_TEXT + 1]) {
  static const unsigned char no_metadata[8] = {0};
  unsigned char digest[SHA256_SIZE];
  struct hmac h;
  hmac_start(&h, b->key, sizeof b->key);
  hmac_add(&h, "koda-bridge-v1", 14);
  hmac_add(&h, b->process_id, strlen(b->process_id));
  hmac_add(&h, p->client, sizeof p->client);
  hmac_add(&h, p->server, sizeof p->server);
  hmac_add(&h, no_metadata, sizeof no_metadata);
  hmac_add(&h, role, strlen(role));
  hmac_end(&h, digest);
  base64url_32(digest, out);
}

static void mac(const struct bridge *b, const struct pair *p, const char *direction,
                const char *path, const struct bytes *body, char out[SHA256_TEXT + 1]) {
  static const unsigned char first[8] = {0, 0, 0, 0, 0, 0, 0, 1};
  unsigned char digest[SHA256_SIZE];
  struct sha256 s;
  struct hmac h;
  sha256_start(&s);
  sha256_add(&s, body->data, body->len);
  sha256_end(&s, digest);
  hmac_start(&h, b->key, sizeof b->key);
  hmac_add(&h, direction, 3);
  hmac_add(&h, p->client, sizeof p->client);
  hmac_add(&h, p->server, sizeof p->server);
  hmac_add(&h, first, sizeof first);
  hmac_add(&h, "POST", 4);
  hmac_add(&h, path, strlen(path));
  hmac_add(&h, digest, sizeof digest);
  hmac_end(&h, digest);
  base64url_32(digest, out);
}

/* A member that is a plain string without escapes, of exactly the length of 32 encoded bytes. */
static bool text_of_32(struct span object, const char *name, char out[SHA256_TEXT + 1]) {
  struct span v;
  if (json_member(object, name, &v) != JSON_FOUND || v.len != SHA256_TEXT + 2 || !json_is_string(v))
    return false;
  memcpy(out, v.at + 1, SHA256_TEXT);
  out[SHA256_TEXT] = '\0';
  return true;
}

static bool challenge(const struct bridge *b, struct http *link, struct pair *p, int64_t deadline) {
  char text[SHA256_TEXT + 1];
  char given[SHA256_TEXT + 1];
  char wanted[SHA256_TEXT + 1];
  char line[128];
  struct bytes answer = {0};
  if (!random_bytes(p->client, sizeof p->client)) return false;
  base64url_32(p->client, text);
  int len = snprintf(line, sizeof line, "{\"v\":1,\"role\":\"client\",\"nonceC\":\"%s\"}", text);
  struct bytes body = {(unsigned char *)line, (size_t)len, 0};
  bool good = http_post(link, "/challenge", NULL, &body, &answer, NULL, SMALL, deadline);
  struct span object = {(const char *)answer.data, answer.len};
  good = good && json_valid(object) && text_of_32(object, "nonceS", text) &&
         base64url_read_32(text, SHA256_TEXT, p->server) && text_of_32(object, "proofS", given);
  bytes_free(&answer);
  if (!good) return false;
  proof(b, p, "server", wanted);
  if (!same_bytes(wanted, given, SHA256_TEXT)) return false;

  proof(b, p, "client", text);
  len = snprintf(line, sizeof line, "{\"proofC\":\"%s\"}", text);
  body.len = (size_t)len;
  good = http_post(link, "/proof", NULL, &body, &answer, NULL, SMALL, deadline);
  bytes_free(&answer);
  return good;
}

bool bridge_send(const struct bridge *b, const char *path, const struct bytes *body,
                 struct bytes *answer, struct line *own) {
  struct http link = {0};
  struct pair p;
  char sent[SHA256_TEXT + 1];
  char given[SHA256_TEXT + 1];
  char wanted[SHA256_TEXT + 1];
  int64_t deadline = now_ms() + PATIENCE;
  link.to = b->path != NULL ? connect_path(b->path, deadline) : connect_port(b->port, deadline);
  if (!line_open(own, link.to)) return false;
  bool good = challenge(b, &link, &p, deadline);
  if (good) {
    mac(b, &p, "req", path, body, sent);
    good = http_post(&link, path, sent, body, answer, given, BRIDGE_ANSWER, deadline);
  }
  if (good) {
    mac(b, &p, "res", path, answer, wanted);
    good = same_bytes(wanted, given, SHA256_TEXT);
  }
  line_close(own);
  bytes_free(&link.ahead);
  wipe(&p, sizeof p);
  return good;
}
