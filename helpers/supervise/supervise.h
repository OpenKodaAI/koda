#ifndef KODA_SUPERVISE_H
#define KODA_SUPERVISE_H

/**
 * `supervise [--stamp <file> --identity <file>] [--remove <folder>] -- <program> <argument>…`
 *
 * Runs a program that may not live longer than the link of its desktop (L24b §5.6). With pipes the
 * standard input carries frames and the first line on the standard error is `<group> <start time>`.
 * With `--stamp` the program owns the terminal, the desktop touches that file instead, and the line
 * goes to the `--identity` file. `--remove` names a folder of this one call that goes with it.
 */
int supervise(int count, char **args);

#endif
