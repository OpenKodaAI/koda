/* One program in a Job Object, so that all it starts can be ended with it. */
#ifndef KODA_CHILD_H
#define KODA_CHILD_H

#include "command.h"

struct child {
  HANDLE process;
  HANDLE job;
  DWORD pid;
  /** Microseconds since 1970. With the id it names a process for good, because ids are reused. */
  int64_t created;
};

struct start {
  const struct command *command;
  const wchar_t *folder;
  /** Its standard streams, or none of them. */
  HANDLE in;
  HANDLE out;
  HANDLE err;
  /** The attribute list of a pseudo console, instead of the streams. */
  void *console;
  /** The name of the job for `kill`, or NULL. A name that is taken is refused. */
  const wchar_t *job;
  /** The program ends when this one does. */
  bool with_us;
  /** It uses the console of this process. Otherwise it gets one of its own without a window. */
  bool shares_console;
  /** Called while the program is in its job and does nothing yet. False ends it. */
  bool (*ready)(const struct child *c);
};

/** False with the last error set. The program runs only once it is in its job. */
bool child_start(const struct start *s, struct child *c);
/** `Global\koda-<name>`: a job is found from every session, also from that of a later connection. */
bool job_name(const wchar_t *name, wchar_t out[160]);
bool process_created(HANDLE process, int64_t *at);
/** Asks the program and its console group to stop, as Ctrl+Break does. */
void child_ask(DWORD pid, bool shares_console);
void child_end(struct child *c, UINT code);
/** Closes the handles. */
void child_forget(struct child *c);

#endif
