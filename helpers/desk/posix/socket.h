/* The socket of `koda-desk`, where it is no child of the Core that uses it (L23 §5.11). */
#ifndef KODA_DESK_SOCKET_H
#define KODA_DESK_SOCKET_H

#include <stdbool.h>

/** The exit codes of `koda-desk` on every POSIX system. */
enum { WRONG_USE = 64, NO_DISPLAY = 69, NO_SOCKET_MADE = 73 };

/** The usual signals end what runs, and every key goes up before the program is gone. */
bool desk_signals(void);
bool desk_no_wait(int fd);

/**
 * Serves one peer after the other at a socket that only this user can open, each only with the
 * token of this start as its first line. It ends a minute after the last one. The exit code.
 */
int desk_listen(const char *path, const char *token_path, int (*serve_peer)(int in, int out));
/** Waits for that socket, says the token and carries everything between it and the standard streams. */
int desk_connect(const char *path, const char *token_path);

#endif
