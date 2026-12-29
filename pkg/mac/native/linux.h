// What the C files of the Linux window share. Their `nkv_*` functions stand for Metal's calls in `metal.blood`, their
// `nkw_*` functions for AppKit's in `window.blood`. Libraries are opened by name when a window or a device is asked for,
// so that the commands and the server run where none of them is installed.
#pragma once
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Graphics cards that are looked at
enum { MOST_CARDS = 16 };
// Pixels of a texture, as in `gpu.blood`
enum { PX_COVERAGE, PX_COLOR, PX_SUMS };
enum { DRAW_OVER, DRAW_ADD, DRAW_MAX, DRAW_REPLACE };

uint64_t nkw_now(void);

// ---- vulkan.c, for window.c

// Devices without Vulkan hold their textures in memory: enough for frames that the CPU drew.
uint64_t nkv_new_plain_device(void);
bool nkv_attach(uint64_t device, void* display, unsigned long window);
// Has `nkv_new_device` take another graphics card from now on.
void nkv_pass_over(uint64_t device);
// Lets go of the window. Waits for the frames under way.
void nkv_detach(void);
bool nkv_is_lost(uint64_t object);
void nkv_lose(uint64_t device);
// The texture of the next frame, 0 when there is none right now.
uint64_t nkv_next(uint64_t device, uint32_t w, uint32_t h, uint32_t* got_w, uint32_t* got_h);
bool nkv_show(void);
// The pixels of a texture of a plain device.
const uint8_t* nkv_pixels(uint64_t texture, uint32_t* w, uint32_t* h);
uint64_t nkv_new_queue(uint64_t device);
uint64_t nkv_new_device(void);
uint64_t nkv_new_texture(uint64_t device, uint32_t format, uint32_t w, uint32_t h, uint32_t mips, uint32_t target);
void nkv_free(uint64_t object);

// ---- window.c, for desktop.c

// What `next_event` tells; `state.blood` has the same numbers and says what the fields are.
enum {
    SAID_WOKEN = 1, SAID_REDRAW, SAID_CLOSE, SAID_QUIT, SAID_SIZE, SAID_SCALE, SAID_FOCUS, SAID_COVERED, SAID_THEME, SAID_MOVED, SAID_ENTERED,
    SAID_LEFT, SAID_BUTTON, SAID_WHEEL, SAID_PINCH, SAID_KEY, SAID_HELD, SAID_COMPOSING, SAID_COMMIT, SAID_HOVER, SAID_HOVER_LEFT, SAID_DROPPED,
    SAID_DIALOG,
};
typedef struct {
    uint32_t kind, a, b, c;
    double x, y, dx, dy;
    uint64_t n, len;
} Said;
void nkw_push(const Said* said, const char* text, uint64_t len);
// The paths of a list of file URIs, a NUL after each. The caller frees it.
char* nkw_paths(const char* list, size_t len, size_t* bytes, uint32_t* count);

// ---- desktop.c: the desktop's dialogs and theme, over D-Bus

void nkd_start(void);
void nkd_stop(void);
// -1 without a connection.
int nkd_fd(void);
void nkd_pump(void);
bool nkd_dark(void);
bool nkd_ask(unsigned long window, bool save, const char* title, const char* dir, const char* name, uint64_t token);
