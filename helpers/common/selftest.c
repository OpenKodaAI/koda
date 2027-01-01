#include "selftest.h"

#include <stdio.h>
#include <string.h>

#include "platform.h"
#include "sha256.h"

enum { PROTOCOL = 1 };

/* RFC 4231, test case 2, in base64url. */
static bool digests(void) {
  static const unsigned char key[] = {'J', 'e', 'f', 'e'};
  static const char text[] = "what do ya want for nothing?";
  unsigned char out[SHA256_SIZE];
  char shown[SHA256_TEXT + 1];
  struct hmac h;
  hmac_start(&h, key, sizeof key);
  hmac_add(&h, text, sizeof text - 1);
  hmac_end(&h, out);
  base64url_32(out, shown);
  return strcmp(shown, "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM") == 0;
}

int selftest(const char *name, const char *more) {
  unsigned char one[SHA256_SIZE] = {0};
  unsigned char two[SHA256_SIZE] = {0};
  if (!digests() || !random_bytes(one, sizeof one) || !random_bytes(two, sizeof two) ||
      same_bytes(one, two, sizeof one))
    return 1;
  int put = printf("{\"helper\":\"%s\",\"protocol\":%d%s}\n", name, PROTOCOL, more);
  return put > 0 && fflush(stdout) == 0 ? 0 : 1;
}
