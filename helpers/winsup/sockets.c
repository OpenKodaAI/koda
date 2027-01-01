#include "sockets.h"

#include <stdlib.h>

#include "request.h"

/* The two headers need the ones above. */
#include <iphlpapi.h>
#include <tlhelp32.h>
#include <ws2tcpip.h>

static void *table(ULONG family) {
  ULONG size = 32 * 1024;
  for (int tries = 0; tries < 8; tries++) {
    void *out = malloc(size);
    if (out == NULL) return NULL;
    DWORD code = GetExtendedTcpTable(out, &size, FALSE, family, TCP_TABLE_OWNER_PID_LISTENER, 0);
    if (code == NO_ERROR) return out;
    free(out);
    if (code != ERROR_INSUFFICIENT_BUFFER) {
      SetLastError(code);
      return NULL;
    }
    /* The table can grow between two calls. */
    size += 4096;
  }
  SetLastError(ERROR_INSUFFICIENT_BUFFER);
  return NULL;
}

static void row(struct bytes *out, int family, const void *address, DWORD port, DWORD pid) {
  wchar_t text[INET6_ADDRSTRLEN];
  if (InetNtopW(family, address, text, INET6_ADDRSTRLEN) == NULL) return;
  say(out, out->data[out->len - 1] == '[' ? "{\"address\":" : ",{\"address\":");
  say_text(out, text);
  say(out, ",\"port\":");
  /* The low half holds the port in the order of the network. */
  say_number(out, ntohs((u_short)(port & 0xffff)));
  say(out, ",\"pid\":");
  say_number(out, pid);
  say(out, "}");
}

static void parents(struct bytes *out) {
  PROCESSENTRY32W entry;
  bool first = true;
  HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  entry.dwSize = sizeof entry;
  if (all == INVALID_HANDLE_VALUE) return;
  for (BOOL more = Process32FirstW(all, &entry); more; more = Process32NextW(all, &entry)) {
    say(out, first ? "[" : ",[");
    first = false;
    say_number(out, entry.th32ProcessID);
    say(out, ",");
    say_number(out, entry.th32ParentProcessID);
    say(out, ",");
    say_text(out, entry.szExeFile);
    say(out, "]");
  }
  (void)CloseHandle(all);
}

int sockets(void) {
  struct bytes out = {0};
  MIB_TCPTABLE_OWNER_PID *four = table(AF_INET);
  if (four == NULL) return refuse_last();
  /* A host without IPv6 has no second table, and that is no failure. */
  MIB_TCP6TABLE_OWNER_PID *six = table(AF_INET6);
  say(&out, "{\"sockets\":[");
  for (DWORD i = 0; i < four->dwNumEntries; i++)
    row(&out, AF_INET, &four->table[i].dwLocalAddr, four->table[i].dwLocalPort, four->table[i].dwOwningPid);
  for (DWORD i = 0; six != NULL && i < six->dwNumEntries; i++)
    row(&out, AF_INET6, six->table[i].ucLocalAddr, six->table[i].dwLocalPort, six->table[i].dwOwningPid);
  free(four);
  free(six);
  say(&out, "],\"parents\":[");
  parents(&out);
  say(&out, "]}");
  return answer(&out);
}
