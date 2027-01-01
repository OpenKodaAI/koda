/* Which programs listen for TCP on this host (L24b §5.30, `koda-winsup ports`). */
#ifndef KODA_SOCKETS_H
#define KODA_SOCKETS_H

/** `{"sockets":[{"address","port","pid"}],"parents":[[pid,parent],…]}`. */
int sockets(void);

#endif
