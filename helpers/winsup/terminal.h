/* A terminal that stays when its connection is gone: a small tmux for one program (L24b §5.30). */
#ifndef KODA_TERMINAL_H
#define KODA_TERMINAL_H

#include "request.h"

/** The system has pseudo consoles (Windows 10 1809, Server 2019). */
bool terminal_possible(void);
/**
 * `{dir, id, job, argv, cwd, keep, env, cols, rows, pipe}`. Holds the last megabyte of output and
 * serves it on `\\.\pipe\koda-<pipe>`. The newest reader gets it, and an older one is let go.
 */
int terminal(const struct request *r, bool (*started)(const char *line));
/**
 * `{pipe}`: joins the standard streams to the terminal. The input is made of the frames `D####:…`
 * for keys and `S#####,#####` for columns and rows. The output is what the program writes.
 */
int terminal_attach(const struct request *r);

#endif
