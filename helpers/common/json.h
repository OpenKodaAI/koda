/*
 * Reads JSON (RFC 8259) in place. It never builds a tree: it checks the whole text first and then
 * walks to the few members a helper asks for. Two members of one name are refused where a member is
 * read, because another reader could take the other one.
 */
#ifndef KODA_JSON_H
#define KODA_JSON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "bytes.h"

struct span {
  const char *at;
  size_t len;
};

/** The text is exactly one value, in valid UTF-8, nested at most 512 deep. */
bool json_valid(struct span text);

enum json_found { JSON_ABSENT, JSON_FOUND, JSON_WRONG };
/** Reads a member of an object in checked text. `JSON_WRONG`: no object, or the name comes twice. */
enum json_found json_member(struct span object, const char *name, struct span *value);

bool json_is_string(struct span value);
/** The string holds exactly this ASCII text, also when it is written with escapes. */
bool json_is(struct span value, const char *text);
/** Both are strings of the same characters, or both are the same integer. */
bool json_same(struct span a, struct span b);
/** The number of UTF-16 units of a string, as JavaScript counts them. */
size_t json_length(struct span string);
/** The number is an integer that JavaScript holds exactly. */
bool json_is_integer(struct span value);
bool json_integer(struct span value, int64_t *out);
/** Adds the string in UTF-8 and a final zero. It refuses a zero and half a surrogate pair in it. */
bool json_text(struct span string, struct bytes *out, size_t limit);
/** Goes through an array. `*from` starts at 0 and is this function's own. */
enum json_found json_item(struct span array, size_t *from, struct span *item);
/** Copies checked text without the white space between its tokens. */
bool json_compact(struct span value, struct bytes *out, size_t limit);

#endif
