/*
 * The little of the X11 protocol that Koda needs, spoken straight to the server. The program is
 * static and needs no library of the host. Only a display of this computer is opened: a name with
 * a host in it can be a screen that SSH forwards from somewhere else.
 */
#ifndef KODA_DESK_X11_H
#define KODA_DESK_X11_H

#include "../../common/platform.h"

enum { EVENT_SIZE = 32, REQUEST_MAX = 512 };

/** One request while it is written. */
struct request {
  unsigned char data[REQUEST_MAX];
  size_t len;
};

struct x11 {
  sock s;
  /** What came and is not read yet. */
  struct bytes in;
  uint16_t sent;
  bool lost;

  uint32_t root;
  uint32_t visual;
  uint32_t black;
  uint32_t white;
  uint16_t width;
  uint16_t height;
  uint8_t depth;
  /** A pixel is 32 bits: blue, green, red and nothing. */
  bool plain_pixels;
  uint8_t min_key;
  uint8_t max_key;
  uint32_t next_id;
  uint32_t id_step;
  uint32_t id_mask;
  uint32_t id_base;

  /** Major opcodes. 0: the server has no such extension. */
  uint8_t xtest;
  uint8_t randr;
  uint8_t shape;
  uint8_t saver;
  uint8_t randr_event;

  /** What events have said since somebody looked. */
  bool keyboard_changed;
  bool displays_changed;
  bool sign_covered;
  bool sign_exposed;
  bool stop_pressed;
  uint32_t sign;
  uint32_t stop;
};

/** `:0` or `unix:0.0`. `authority` is a path or null. */
bool x11_open(struct x11 *x, const char *display, const char *authority);
void x11_close(struct x11 *x);
uint32_t x11_id(struct x11 *x);

void request_start(struct request *r, uint8_t opcode, uint8_t second);
void put8(struct request *r, uint8_t value);
void put16(struct request *r, uint32_t value);
void put32(struct request *r, uint32_t value);
void put_text(struct request *r, const char *text, size_t len);

/** Without an answer. An error of the server is ignored. */
bool x11_send(struct x11 *x, struct request *r);
/** The whole answer, at least 32 bytes. False: the server refused, or it has gone (`lost`). */
bool x11_ask(struct x11 *x, struct request *r, struct bytes *answer);
/** The server did everything that was sent. */
bool x11_sync(struct x11 *x);
/** Reads what has come and takes its events. Never waits. */
void x11_events(struct x11 *x);

uint16_t get16(const unsigned char *at);
uint32_t get32(const unsigned char *at);

/** The cookie for a display in an Xauthority file, or false when there is none. */
bool cookie_for(const char *file, const char *display, struct bytes *cookie);

#endif
