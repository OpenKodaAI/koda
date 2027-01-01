/* The children of the Core on this computer (L01 §5.11). */
#ifndef KODA_OWN_H
#define KODA_OWN_H

/**
 * `own <pid> "<program>" <arguments>`: runs the program with the streams, the folder and the
 * variables of this process, in a Job Object that ends when this process or the owner `<pid>` does.
 * The answer is the code of the program. What the program leaves behind goes on until the owner ends,
 * as in a process group of a POSIX system, because the owner then holds the job.
 */
int own(void);

#endif
