/* The two jobs of `koda-hook` that go through the bridge (L05 §5.6). */
#ifndef KODA_RELAY_H
#define KODA_RELAY_H

#include "bridge.h"

/** Asks for one decision about the call on standard input. Returns the exit code: 0, or 2 to block. */
int relay_hook(const struct bridge *b);
/** Says "deny" when nothing better is known. */
int relay_deny(void);
/**
 * Carries MCP messages, one on each line and each on its own connection. A call that fails gets an
 * error for an answer. Returns 0 at the end of the input. A broken line or output ends the program
 * with 1.
 */
int relay_mcp(const struct bridge *b);

#endif
