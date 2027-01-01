/* The two ways to run a program on a Windows host (L24b §5.30). */
#ifndef KODA_RUN_H
#define KODA_RUN_H

#include "child.h"

/** The parts that every request for a program has: `argv`, `cwd`, `keep` and `env`. */
struct wanted {
  struct command command;
  wchar_t *folder;
};
bool wanted_read(const struct request *r, struct wanted *w);
void wanted_free(struct wanted *w);

/** `<folder>\<id>.<ending>` for the members `dir` and `id`. The caller frees it. */
wchar_t *file_of(const struct request *r, const wchar_t *ending);
/** Writes `text` under a temporary name and then gives the file its name. */
bool put_file(const wchar_t *path, const char *text);

/**
 * A durable command: `{dir, id, job, argv, cwd, keep, env}`. The input is `<id>.in` when that file
 * exists. The output goes to `<id>.out` and `<id>.err`, 8 MiB each. `<id>.pid` holds
 * `<pid> <created>` and `<id>.status` the code once it has ended, with `full` after it when the disk
 * had no room for the output. `started` is called with the line that names it.
 */
int run_durable(const struct request *r, bool (*started)(const char *line));
/**
 * The same with frames on the standard input, or with `hb` on the console of the connection. It ends
 * with this process. A `job` gives it a name for `kill`.
 */
int run_streaming(const struct request *r);
/**
 * Copies the two files of a durable command to the standard streams until it has ended, or until it
 * is lost: its program is gone and nobody writes the code. With a mark the standard error begins
 * with `<mark> <pid> <created>` and ends with `<mark> end <code>|lost [full]`.
 */
int run_follow(const struct request *r);
/**
 * `{pid, created, job | jobs, grace}`: asks, waits `grace` milliseconds (five seconds without it) and
 * ends the job with the code 137. Of `jobs` it takes the one that holds the process.
 */
int run_kill(const struct request *r);
/** `{pid}`: `{"pid":…,"created":…}` when it runs, else both are null. */
int run_proc(const struct request *r);

#endif
