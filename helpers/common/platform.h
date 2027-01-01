/*
 * What differs between POSIX and Windows. Each function fails closed: `false` or a negative number
 * says that nothing after it may be believed. Times are milliseconds of a clock that never jumps.
 */
#ifndef KODA_PLATFORM_H
#define KODA_PLATFORM_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "bytes.h"

#ifdef _WIN32
#include <winsock2.h>
typedef SOCKET sock;
#define NO_SOCKET INVALID_SOCKET
#else
typedef int sock;
#define NO_SOCKET (-1)
#endif

/** Each helper has this instead of `main`. The arguments are UTF-8 on every system. */
int helper(int count, char **args);

/** A program that starts with a closed or shared standard stream stops here. */
bool platform_start(void);
int64_t now_ms(void);
bool random_bytes(void *out, size_t len);

/** Loopback only. `NO_SOCKET` when the peer does not answer before `deadline`. */
sock connect_port(uint16_t port, int64_t deadline);
/** An absolute path of a Unix socket. Windows has none for its own programs, so it refuses. */
sock connect_path(const char *path, int64_t deadline);
void close_socket(sock s);
/** Returns the bytes read, 0 at the end, -1 on an error or at the deadline. A deadline of 0 waits. */
long socket_read(sock s, void *into, size_t len, int64_t deadline);
bool socket_write(sock s, const void *from, size_t len, int64_t deadline);

/** Returns the bytes read, 0 at the end, -1 on an error. It waits as long as the writer does. */
long input_read(void *into, size_t len);
/** Writes all of it before the deadline, or fails. */
bool output_write(const void *from, size_t len, int64_t deadline);

bool absolute_path(const char *path);
/**
 * Reads a file that only this user can read: a regular file with one name, in a folder that only
 * this user can enter, reached without a link. The file may not change while it is read.
 */
bool read_private_file(const char *path, struct bytes *into, size_t limit);

#endif
