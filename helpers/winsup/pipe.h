/* A named pipe that only this user can open, with a deadline for each step. */
#ifndef KODA_PIPE_H
#define KODA_PIPE_H

#include "request.h"

/** `\\.\pipe\koda-<name>`. */
bool pipe_name(const wchar_t *name, wchar_t out[160]);
/** A new instance of the pipe. `first` refuses a name that somebody else has already taken. */
HANDLE pipe_serve(const wchar_t *path, bool first);
/** Waits for the other side. `INFINITE` waits for good. */
bool pipe_accept(HANDLE pipe, DWORD ms);
/** Opens the pipe, waits while it is busy, and refuses a server of another user. */
HANDLE pipe_open(const wchar_t *path, DWORD ms);
/** The number of bytes read, 0 at the end, -1 on a failure or after the time. */
long pipe_read(HANDLE pipe, void *into, size_t len, DWORD ms);
bool pipe_write(HANDLE pipe, const void *from, size_t len, DWORD ms);
/** The descriptor for this user and the system, and for nobody else. The caller frees it. */
PSECURITY_DESCRIPTOR only_us(void);

#endif
