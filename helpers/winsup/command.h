/* A list of arguments as Windows wants it: one line of text, and a block of variables. */
#ifndef KODA_COMMAND_H
#define KODA_COMMAND_H

#include "request.h"

struct command {
  /** The full path of the program, or of `cmd.exe` for a batch file. */
  wchar_t *program;
  wchar_t *line;
  /** `NAME=value` texts, each with its zero, and one zero more. */
  wchar_t *block;
};

/**
 * `argv[0]` is a full path, or a name that is looked for in the `PATH` of the new process and
 * nowhere else. `keep` names variables that are taken from this process, and `set` holds
 * `NAME=value`. A batch file gets its arguments through variables, because `cmd.exe` would read
 * them as commands (L24b §5.30). False with the last error set.
 */
bool command_make(struct command *c, const struct texts *argv, const struct texts *keep,
                  const struct texts *set);
void command_free(struct command *c);

#endif
