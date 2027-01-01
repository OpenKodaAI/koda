/*
 * What `koda-winsup` is asked and what it answers. The request is one line of JSON on the standard
 * input, never an argument, because other users of a host can read a command line (L24b §5.30).
 * The answer is one line of JSON. A refusal is `{"error":"…","code":<number of Windows>}` with the
 * exit code 1.
 */
#ifndef KODA_REQUEST_H
#define KODA_REQUEST_H

#include <stdbool.h>
#include <stdint.h>
#include <winsock2.h>
#include <windows.h>

#include "../common/bytes.h"
#include "../common/json.h"

enum { REQUEST_LIMIT = 4 * 1024 * 1024 };

struct request {
  struct bytes line;
  struct span root;
};

struct texts {
  wchar_t **at;
  size_t count;
};

/** Reads up to the first line feed and not one byte more: what follows belongs to the frames. */
bool request_read(struct request *r, HANDLE from);
/**
 * The request of this process: from the variable `KODA_WINSUP_REQUEST` when it is there, because the
 * standard input of a terminal is its keyboard, else from the standard input. The variable goes.
 */
bool request_take(struct request *r);
void request_free(struct request *r);

/** The text of a member, or NULL when it is missing or no text. The caller frees it. */
wchar_t *want_text(const struct request *r, const char *name);
bool want_number(const struct request *r, const char *name, int64_t least, int64_t most, int64_t *out);
/** A missing flag is false. */
bool want_flag(const struct request *r, const char *name, bool *out);
/** A missing list is empty. */
bool want_texts(const struct request *r, const char *name, struct texts *out);
void texts_free(struct texts *t);

/** A name that is one part of a path or of a pipe: letters, digits, `-` and `_`, at most 100. */
bool plain_name(const wchar_t *name);

/**
 * The member `mark` (L24b §5.30): a word of the desktop that no profile of the host prints. With it
 * the standard output begins with `<mark>`, and the standard error says `<mark> <words>`. False when
 * it is no plain name. A request without one speaks as before.
 */
bool mark_read(const struct request *r);
bool marked(void);
/** `<mark>` on the standard output. */
bool mark_output(void);
/** `<mark> <words>` on the standard error, and `<mark>` alone for NULL. */
bool mark_say(const char *words);

void say(struct bytes *out, const char *text);
void say_number(struct bytes *out, int64_t number);
/** The text in quotes, or `null`. Half a surrogate pair is written as an escape. */
void say_text(struct bytes *out, const wchar_t *text);
/** From now on `write` takes the answers, not the standard output. */
void answer_through(bool (*write)(const char *line));
/** Prints the line and returns the exit code. */
int answer(struct bytes *out);
/** With a mark it is `<mark> fail <error>` on the standard error, so it is no output of a program. */
int refuse(const char *error, DWORD code);
/** Names the last failure of Windows. */
int refuse_last(void);

#endif
