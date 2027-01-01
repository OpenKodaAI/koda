/* Programs that outlive the connection which started them (L24b §5.30, "Two tiers"). */
#ifndef KODA_DETACH_H
#define KODA_DETACH_H

#include "request.h"

/**
 * `detach run` and `detach pty`: starts this program again outside the job of the connection and
 * hands it the request over a pipe of this user. The answer is
 * `{"pid":…,"created":…,"supervisor":…,"via":"wmi"|"breakaway"}`. With the flag `follow` it goes on
 * as `follow` instead.
 */
int detach(const char *what, const struct request *r);
/** The other side: reads the request and the variables from `\\.\pipe\koda-<name>`. */
int detached(const char *what, const char *name);
/** Tells the starter which program runs. Used as `started` of `run_durable`. */
bool detached_started(const char *line);
/** `Win32_Process.Create`. The new process has no job and no console of this one. */
bool wmi_start(const wchar_t *line, DWORD *pid);

#endif
