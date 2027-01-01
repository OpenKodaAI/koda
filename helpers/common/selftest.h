#ifndef KODA_SELFTEST_H
#define KODA_SELFTEST_H

/**
 * What a probe runs before it trusts a helper on a host (L24b §5.6): the program starts, its
 * digests are right and the system gives random bytes. It prints the name and the version of the
 * protocol on one line, with the JSON members of `more`, and returns 0.
 */
int selftest(const char *name, const char *more);

#endif
