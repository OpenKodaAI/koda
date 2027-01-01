#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "x11.h"

enum { LOCAL = 256, WILD = 65535, FILE_MAX = 64 * 1024 };

/* The file belongs to this user. Some systems keep it in a folder that others may enter. */
static bool read_file(const char *path, struct bytes *into) {
  unsigned char part[1024];
  struct stat s;
  ssize_t got = -1;
  int fd = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
  if (fd == -1) return false;
  if (fstat(fd, &s) == 0 && S_ISREG(s.st_mode) && s.st_uid == getuid())
    while ((got = read(fd, part, sizeof part)) > 0)
      if (!bytes_add(into, part, (size_t)got, FILE_MAX)) break;
  wipe(part, sizeof part);
  (void)close(fd);
  return got == 0;
}

struct field {
  const unsigned char *at;
  size_t len;
};

static bool field(const struct bytes *file, size_t *at, struct field *out) {
  if (file->len - *at < 2) return false;
  size_t len = (size_t)file->data[*at] << 8 | file->data[*at + 1];
  if (file->len - *at - 2 < len) return false;
  *out = (struct field){file->data + *at + 2, len};
  *at += 2 + len;
  return true;
}

static bool is(struct field f, const char *text) {
  return f.len == strlen(text) && memcmp(f.at, text, f.len) == 0;
}

bool cookie_for(const char *path, const char *display, struct bytes *cookie) {
  struct bytes file = {0};
  char here[256] = "";
  struct field other = {0};
  struct field found = {0};
  (void)gethostname(here, sizeof here - 1);
  size_t at = 0;
  if (read_file(path, &file))
    while (found.at == NULL && file.len - at >= 2) {
      unsigned family = (unsigned)file.data[at] << 8 | file.data[at + 1];
      struct field address;
      struct field number;
      struct field name;
      struct field data;
      at += 2;
      if (!field(&file, &at, &address) || !field(&file, &at, &number) ||
          !field(&file, &at, &name) || !field(&file, &at, &data))
        break;
      if (!is(name, "MIT-MAGIC-COOKIE-1") || (number.len > 0 && !is(number, display))) continue;
      if (family == WILD || (family == LOCAL && is(address, here))) found = data;
      else if (other.at == NULL) other = data;
    }
  if (found.at == NULL) found = other;
  bool good = found.at != NULL && bytes_add(cookie, found.at, found.len, 256);
  bytes_free(&file);
  return good;
}
