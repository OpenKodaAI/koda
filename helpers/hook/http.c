#include "http.h"

#include <stdio.h>
#include <string.h>

#include "../common/sha256.h"

enum { HEAD = 16384, CHUNK_LINE = 64 };

struct head {
  int status;
  bool chunked;
  bool has_length;
  size_t length;
  bool has_auth;
  char auth[SHA256_TEXT + 1];
};

static bool more(struct http *h, size_t limit, int64_t deadline) {
  unsigned char part[8192];
  long got = socket_read(h->to, part, sizeof part, deadline);
  return got > 0 && bytes_add(&h->ahead, part, (size_t)got, limit);
}

static char lower(char c) { return c >= 'A' && c <= 'Z' ? (char)(c + 32) : c; }

static bool is_name(const char *line, size_t len, const char *name) {
  if (strlen(name) != len) return false;
  for (size_t i = 0; i < len; i++)
    if (lower(line[i]) != name[i]) return false;
  return true;
}

static bool is_value(const char *value, size_t len, const char *text) {
  return is_name(value, len, text);
}

static bool decimal(const char *text, size_t len, size_t *out) {
  *out = 0;
  if (len == 0 || len > 9) return false;
  for (size_t i = 0; i < len; i++) {
    if (text[i] < '0' || text[i] > '9') return false;
    *out = *out * 10 + (size_t)(text[i] - '0');
  }
  return true;
}

/* One header line. A second length, a second MAC and an unknown coding are refused. */
static bool header(struct head *to, const char *line, size_t len) {
  const char *colon = memchr(line, ':', len);
  if (colon == NULL || colon == line || line[0] == ' ' || line[0] == '\t') return false;
  size_t name = (size_t)(colon - line);
  const char *value = colon + 1;
  size_t left = len - name - 1;
  while (left > 0 && (*value == ' ' || *value == '\t')) value++, left--;
  while (left > 0 && (value[left - 1] == ' ' || value[left - 1] == '\t')) left--;
  if (is_name(line, name, "content-length")) {
    if (to->has_length || to->chunked || !decimal(value, left, &to->length)) return false;
    to->has_length = true;
  } else if (is_name(line, name, "transfer-encoding")) {
    if (to->has_length || to->chunked || !is_value(value, left, "chunked")) return false;
    to->chunked = true;
  } else if (is_name(line, name, "x-koda-auth")) {
    if (to->has_auth || left != SHA256_TEXT) return false;
    memcpy(to->auth, value, left);
    to->auth[left] = '\0';
    to->has_auth = true;
  }
  return true;
}

static bool status_line(struct head *to, const char *line, size_t len) {
  size_t code;
  if (len < 12 || memcmp(line, "HTTP/1.1 ", 9) != 0 || (len > 12 && line[12] != ' ')) return false;
  if (!decimal(line + 9, 3, &code)) return false;
  to->status = (int)code;
  return true;
}

/* Reads one head and removes it from what came ahead. */
static bool head(struct http *h, struct head *to, int64_t deadline) {
  size_t end = 0;
  memset(to, 0, sizeof *to);
  for (;;) {
    for (; end + 4 <= h->ahead.len; end++)
      if (memcmp(h->ahead.data + end, "\r\n\r\n", 4) == 0) goto found;
    if (!more(h, HEAD + 8192, deadline) || end > HEAD) return false;
  }
found:;
  const char *at = (const char *)h->ahead.data;
  const char *stop = at + end + 2;
  for (bool first = true; at < stop; first = false) {
    const char *line_end = memchr(at, '\r', (size_t)(stop - at));
    if (line_end == NULL || line_end[1] != '\n') return false;
    size_t len = (size_t)(line_end - at);
    if (memchr(at, '\n', len) != NULL || memchr(at, '\0', len) != NULL) return false;
    if (first ? !status_line(to, at, len) : !header(to, at, len)) return false;
    at = line_end + 2;
  }
  bytes_drop(&h->ahead, end + 4);
  return true;
}

static bool part(struct http *h, size_t len, struct bytes *into, size_t limit, int64_t deadline) {
  while (len > 0) {
    if (h->ahead.len == 0 && !more(h, HEAD + 8192, deadline)) return false;
    size_t now = h->ahead.len < len ? h->ahead.len : len;
    if (!bytes_add(into, h->ahead.data, now, limit)) return false;
    bytes_drop(&h->ahead, now);
    len -= now;
  }
  return true;
}

/* Reads a line that ends with CRLF, without it. */
static bool line(struct http *h, char out[CHUNK_LINE], int64_t deadline) {
  size_t end = 0;
  for (;;) {
    for (; end + 2 <= h->ahead.len; end++)
      if (h->ahead.data[end] == '\r' && h->ahead.data[end + 1] == '\n') goto found;
    if (end >= CHUNK_LINE || !more(h, HEAD + 8192, deadline)) return false;
  }
found:
  if (end >= CHUNK_LINE) return false;
  memcpy(out, h->ahead.data, end);
  out[end] = '\0';
  bytes_drop(&h->ahead, end + 2);
  return strlen(out) == end;
}

static bool chunk_size(const char *text, size_t *out) {
  *out = 0;
  if (*text == '\0' || strlen(text) > 7) return false;
  for (; *text != '\0'; text++) {
    char c = lower(*text);
    if (c >= '0' && c <= '9') *out = *out * 16 + (size_t)(c - '0');
    else if (c >= 'a' && c <= 'f') *out = *out * 16 + (size_t)(c - 'a' + 10);
    else return false;
  }
  return true;
}

static bool chunks(struct http *h, struct bytes *into, size_t limit, int64_t deadline) {
  char text[CHUNK_LINE];
  size_t size;
  do {
    if (!line(h, text, deadline) || !chunk_size(text, &size)) return false;
    if (!part(h, size, into, limit, deadline)) return false;
    /* No trailer: the peer has no use for one, and it would come after the proved body. */
    if (!line(h, text, deadline) || text[0] != '\0') return false;
  } while (size > 0);
  return true;
}

static bool request(struct http *h, const char *path, const char *auth, const struct bytes *body,
                    int64_t deadline) {
  char text[512];
  int len = snprintf(text, sizeof text,
                     "POST %s HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n"
                     "Content-Length: %lu\r\n%s%s%s\r\n",
                     path, (unsigned long)body->len, auth != NULL ? "X-Koda-Auth: " : "",
                     auth != NULL ? auth : "", auth != NULL ? "\r\n" : "");
  return len > 0 && (size_t)len < sizeof text && socket_write(h->to, text, (size_t)len, deadline) &&
         socket_write(h->to, body->data, body->len, deadline);
}

bool http_post(struct http *h, const char *path, const char *auth, const struct bytes *body,
               struct bytes *answer, char *auth_back, size_t limit, int64_t deadline) {
  struct head to;
  if (h->ahead.len != 0 || !request(h, path, auth, body, deadline)) return false;
  for (;;) {
    if (!head(h, &to, deadline)) return false;
    if (to.status != 102 || auth == NULL) break;
    deadline = 0;
  }
  if (to.status != 200 && to.status != 202) return false;
  if (auth_back != NULL) {
    if (!to.has_auth) return false;
    memcpy(auth_back, to.auth, sizeof to.auth);
  }
  if (to.chunked) return chunks(h, answer, limit, deadline);
  return to.has_length && to.length <= limit && part(h, to.length, answer, limit, deadline);
}
