/* What the desktop asks about files of a Windows host (L24b §5.30, `koda-winsup fs`). */
#ifndef KODA_FILES_H
#define KODA_FILES_H

/**
 * One request on each line of the standard input and one answer for each, in order, until the
 * input ends. So one connection serves many of them.
 *
 * `{op:"realpath", path}` `{op:"lstat", path}` `{op:"rename", from, to}` (replaces a file)
 * `{op:"move", from, to}` `{op:"copy", from, to}` (never replace) `{op:"symlink", path, target, dir}`
 * `{op:"secure-dir", path}` (makes the folder when it is missing).
 */
int files(void);

#endif
