// AppKit's part of `window.blood`, made with X11: one window, its input, the clipboard and what is dragged here. Runs on the
// thread that opened the window, except `nkw_wake` and `nkw_now`.
#ifdef __linux__
#define _GNU_SOURCE
#include "linux.h"
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <time.h>
#include <unistd.h>

uint64_t nkw_now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}

static pthread_once_t bell_once = PTHREAD_ONCE_INIT;
static int bell = -1;
static _Atomic bool woken, asked_to_end;
static void make_bell(void) { bell = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK); }
static void ring(void) {
    uint64_t one = 1;
    if (write(bell, &one, sizeof one) < 0) return; // Full: it rings already
}
void nkw_wake(void) {
    pthread_once(&bell_once, make_bell);
    if (!atomic_exchange(&woken, true)) ring();
}

uint64_t nkw_local_time(char* out, uint64_t most) {
    time_t now = time(NULL);
    struct tm t;
    return localtime_r(&now, &t) ? strftime(out, most, "%Y-%m-%d-%H%M%S", &t) : 0;
}

// Opened, or why not
enum { OPENED, NO_LIBRARIES, NO_DISPLAY, OPEN_ALREADY, NOT_BUILT };
typedef struct {
    double width, height, min_width, min_height, x, y;
    uint32_t placed, resizable, activate, accessory, ignore_mouse, behind, transparent, spare;
} Wanted;

#if __has_include(<X11/Xlib.h>) && __has_include(<X11/XKBlib.h>) && __has_include(<X11/extensions/XInput2.h>) && __has_include(<X11/extensions/Xrandr.h>)
#include <X11/XKBlib.h>
#include <X11/Xatom.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XInput2.h>
#include <X11/extensions/Xrandr.h>
#include <X11/keysym.h>
#include <dlfcn.h>
#include <errno.h>
#include <langinfo.h>
#include <locale.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <wchar.h>
#if __has_include(<xcb/present.h>)
#include <xcb/present.h>
#define WITH_PRESENT
#endif

#define X11_CALLS(X) \
    X(XInitThreads) X(XOpenDisplay) X(XCloseDisplay) X(XCreateWindow) X(XDestroyWindow) X(XMapRaised) X(XMapWindow) X(XSelectInput) X(XPending) \
    X(XNextEvent) X(XCheckIfEvent) X(XFilterEvent) X(XGetEventData) X(XFreeEventData) X(XInternAtoms) X(XInternAtom) X(XChangeProperty) \
    X(XDeleteProperty) X(XGetWindowProperty) X(XFree) X(XFlush) X(XSync) X(XSendEvent) X(XSetErrorHandler) X(XSetIOErrorHandler) X(XDefineCursor) \
    X(XCreateFontCursor) X(XSetWMNormalHints) X(XSetWMHints) X(XSetClassHint) X(XSetWMProtocols) X(XTranslateCoordinates) X(XCreateGC) X(XFreeGC) \
    X(XCreateImage) X(XPutImage) X(XSetSelectionOwner) X(XGetSelectionOwner) X(XConvertSelection) X(XQueryExtension) X(XLookupString) \
    X(XRefreshKeyboardMapping) X(XSupportsLocale) X(XSetLocaleModifiers) X(XOpenIM) X(XCloseIM) X(XGetIMValues) X(XSetIMValues) X(XCreateIC) \
    X(XDestroyIC) X(XSetICFocus) X(XUnsetICFocus) X(XSetICValues) X(XGetICValues) X(XmbResetIC) X(Xutf8LookupString) X(XVaCreateNestedList) \
    X(XRegisterIMInstantiateCallback) X(XUnregisterIMInstantiateCallback) X(XkbQueryExtension) X(XkbSelectEvents) X(XkbSelectEventDetails) \
    X(XkbSetDetectableAutoRepeat) X(XkbGetState) X(XkbKeycodeToKeysym) X(XkbKeysymToModifiers) X(XkbRefreshKeyboardMapping)
#define XI_CALLS(X) X(XIQueryVersion) X(XISelectEvents) X(XIQueryDevice) X(XIFreeDeviceInfo) X(XIGetProperty)
#define RANDR_CALLS(X) \
    X(XRRQueryExtension) X(XRRSelectInput) X(XRRUpdateConfiguration) X(XRRGetScreenResourcesCurrent) X(XRRFreeScreenResources) X(XRRGetCrtcInfo) \
    X(XRRFreeCrtcInfo)
#define ATOMS(X) \
    X(WM_PROTOCOLS) X(WM_DELETE_WINDOW) X(WM_CLIENT_MACHINE) X(_NET_WM_PING) X(_NET_WM_PID) X(_NET_WM_NAME) X(_NET_WM_STATE) \
    X(_NET_WM_STATE_FULLSCREEN) X(_NET_WM_STATE_HIDDEN) X(_NET_WM_STATE_BELOW) X(_NET_WM_STATE_SKIP_TASKBAR) X(_NET_WM_WINDOW_OPACITY) \
    X(_NET_WM_USER_TIME) X(_NET_ACTIVE_WINDOW) X(_GTK_THEME_VARIANT) X(UTF8_STRING) X(CLIPBOARD) X(CLIPBOARD_MANAGER) X(SAVE_TARGETS) X(TARGETS) \
    X(TIMESTAMP) X(MULTIPLE) X(ATOM_PAIR) X(INCR) X(TEXT) X(XdndAware) X(XdndEnter) X(XdndPosition) X(XdndStatus) X(XdndLeave) X(XdndDrop) \
    X(XdndFinished) X(XdndSelection) X(XdndTypeList) X(XdndActionCopy)

#define FIELD(name) __typeof__(&name) name;
static struct {
    bool tried, whole;
#define X FIELD
    X11_CALLS(X) XI_CALLS(X) RANDR_CALLS(X)
#undef X
    void (*XSetIOErrorExitHandler)(Display*, void (*)(Display*, void*), void*);
    Cursor (*XcursorLibraryLoadCursor)(Display*, const char*);
    void (*XShapeCombineRectangles)(Display*, Window, int, int, int, XRectangle*, int, int, int);
    int (*xkb_keysym_to_utf8)(uint32_t, char*, size_t);
#ifdef WITH_PRESENT
    __typeof__(&xcb_connect) xcb_connect;
    __typeof__(&xcb_disconnect) xcb_disconnect;
    __typeof__(&xcb_connection_has_error) xcb_connection_has_error;
    __typeof__(&xcb_get_file_descriptor) xcb_get_file_descriptor;
    __typeof__(&xcb_generate_id) xcb_generate_id;
    __typeof__(&xcb_flush) xcb_flush;
    __typeof__(&xcb_poll_for_event) xcb_poll_for_event;
    __typeof__(&xcb_get_extension_data) xcb_get_extension_data;
    __typeof__(&xcb_present_select_input) xcb_present_select_input;
    __typeof__(&xcb_present_notify_msc) xcb_present_notify_msc;
    xcb_extension_t* xcb_present_id;
#endif
} x;

#define ATOM_NUMBER(name) A_##name,
enum { ATOMS(ATOM_NUMBER) ATOM_COUNT };

// Frames, as in `state.blood`
#define REDRAW_FALLBACK 50000000u
#define MOST_AHEAD 64
#define SECOND 1000000000u
// How long another program may take to hand over the next piece of what it copied
#define PATIENCE (2 * (uint64_t)SECOND)
// and all of it, while the window waits
#define WHOLE (5 * (uint64_t)SECOND)
#define MOST_TEXT ((size_t)64 << 20)
#define PIECE ((size_t)256 << 10)
#define MOST_SENDING 16
// Frames in a row that a graphics card does not take before the CPU draws, at first and when it is tried again
#define STALLED 30
#define STILL_STALLED 5
// Rebuilding a swapchain for each failed presentation can take much longer than a frame.
#define STALL_LIMIT (3 * (uint64_t)SECOND)
// It is tried again after this long, then twice as long, and so on
#define NEXT_TRY (5 * (uint64_t)SECOND)
#define MOST_TRIES 6
// Frames in a row that it takes until the tries count from the start
#define TAKES_AGAIN 60
#define MOST_LOSSES 3

typedef struct { Said said; char* text; } Queued;
typedef struct { int number; bool upright, known; double step, last; } Axis;
typedef struct { int id, n; bool fingers; Axis axes[4]; } Pointing;
typedef struct { int x, y, w, h; double rate; } Screen_;
// Held by the kinds it is offered as and by whoever is still being sent it
typedef struct { uint32_t refs; size_t len; uint8_t bytes[]; } Block;
typedef struct { Atom kind; Block* block; } Copied;
typedef struct Sending {
    struct Sending* next;
    Window to;
    Atom property, kind;
    Block* block;
    size_t at;
    uint64_t since;
} Sending;
typedef struct { uint64_t device, queue; } Drawer;

static struct {
    Display* d;
    Window win, root;
    bool dead, mapped, hidden, covered, focused, told_covered, full;
    uint32_t w, h;
    double scale;
    Atom atoms[ATOM_COUNT];
    GC gc;
    Time time;
    struct sigaction before[3];

    Drawer card, cpu;
    bool by_card;
    uint64_t plain; // the frame, when the CPU draws
    uint32_t plain_w, plain_h;
    uint32_t refused, taken; // frames in a row
    uint64_t refused_since;
    uint32_t tries, losses; // tries of this card since it last worked; how often it went away
    uint64_t try_at; // 0 when no card is to be tried again
    // Cards that broke, kept for whoever still has their numbers.
    Drawer broken[MOST_CARDS * MOST_LOSSES];
    uint32_t broken_n;

    Queued* said;
    size_t said_from, said_n, said_most;
    char* text; // of the event told last

    bool pending, due, ticking;
    uint64_t asked_at, last_frame;
    uint32_t ahead;
#ifdef WITH_PRESENT
    xcb_connection_t* present;
    uint8_t present_code;
    uint32_t serial;
    uint64_t msc;
#endif
    Screen_ screens[16];
    int screen_n, randr;
    double rate;

    int xkb, xi;
    unsigned alt, super;
    uint32_t held;
    bool down[256];

    XIM im;
    XIC ic;
    bool ime, waits_for_im;
    wchar_t* composing;
    size_t composing_n;
    int caret, spot_x, spot_y;

    Pointing pointing[32];
    int pointing_n, buttons;
    bool left_late;
    double pinch;

    int cursor;
    Cursor cursors[16];

    Atom clipboard; // the selection that stands for it
    char* clipboard_name;
    Copied copied[8];
    int copied_n;
    Time copied_at;
    // Who did not answer when asked what is copied, and when
    Window silent;
    uint64_t silent_at;
    // All formats requested while handling one input event belong to the same paste.
    Window giver;
    uint64_t give_until;
    uint32_t cut_off;
    Sending* sending;

    Window drag;
    Atom drag_into;
    bool drag_files, drag_asked, drag_there, drag_dropped;
    double drag_x, drag_y;
    char* drag_paths;
    size_t drag_bytes;
    uint32_t drag_count;
} s;
#define A(name) s.atoms[A_##name]

// ---- What happened

static bool same_kind(const Queued* q, uint32_t kind) { return q->said.kind == kind; }
void nkw_push(const Said* said, const char* text, uint64_t len) {
    if (s.said_n > 0) {
        Queued* last = &s.said[s.said_from + s.said_n - 1];
        // Where the pointer or the window's edge was in between is of no use to a program that is behind
        if ((said->kind == SAID_MOVED || said->kind == SAID_SIZE) && same_kind(last, said->kind)) {
            last->said = *said;
            return;
        }
    }
    if (s.said_from + s.said_n == s.said_most) {
        if (s.said_from > s.said_most / 2) {
            memmove(s.said, s.said + s.said_from, s.said_n * sizeof *s.said);
            s.said_from = 0;
        } else {
            size_t most = s.said_most ? s.said_most * 2 : 64;
            Queued* more = realloc(s.said, most * sizeof *more);
            if (!more) return;
            s.said = more, s.said_most = most;
        }
    }
    char* copy = NULL;
    if (len) {
        copy = malloc(len);
        if (!copy) return;
        memcpy(copy, text, len);
    }
    Queued* q = &s.said[s.said_from + s.said_n++];
    q->said = *said, q->said.len = len, q->text = copy;
}
static void say(uint32_t kind, uint32_t a) { nkw_push(&(Said){.kind = kind, .a = a}, NULL, 0); }

static bool take(uint64_t now, Said* out) {
    if (s.pending && !s.due && now - s.asked_at >= REDRAW_FALLBACK) s.due = true;
    if (s.said_n > 0 && !(s.due && s.ahead >= MOST_AHEAD)) {
        if (s.due) s.ahead++;
        Queued* q = &s.said[s.said_from++];
        if (--s.said_n == 0) s.said_from = 0;
        *out = q->said;
        s.text = q->text;
        return true;
    }
    if (!s.due) return false;
    s.pending = s.due = false;
    s.ahead = 0;
    s.last_frame = now;
    *out = (Said){.kind = SAID_REDRAW};
    return true;
}
// The text of the event `nkw_next` told last.
void nkw_text(char* out, uint64_t len) {
    if (s.text) memcpy(out, s.text, len);
}

// ---- Properties and messages

// X counts four-byte units on the wire, but returns a long for each 32-bit item.
static void* property(Window w, Atom name, bool take_away, int expected, size_t most, Atom* type, size_t* n) {
    int format = 0;
    unsigned long items = 0, left = 0;
    unsigned char* data = NULL;
    *type = None, *n = 0;
    long units = (long)((most + 3) / 4);
    if (x.XGetWindowProperty(s.d, w, name, 0, units, take_away, AnyPropertyType, type, &format, &items, &left, &data) != Success) return NULL;
    bool large = left || items * (unsigned)format / 8 > most;
    // xclip omits the size hint when starting an incremental transfer.
    bool marker = take_away && *type == A(INCR) && format == 32 && items <= 1;
    if (large || (format != expected && !marker)) {
        if (data) x.XFree(data);
        if (left && take_away) x.XDeleteProperty(s.d, w, name);
        if (large) *n = SIZE_MAX;
        else *type = None;
        return NULL;
    }
    *n = format == 32 ? items * sizeof(long) : items * (unsigned)format / 8;
    return data;
}
static void set_atoms(Atom name, const Atom* list, int n) { x.XChangeProperty(s.d, s.win, name, XA_ATOM, 32, PropModeReplace, (const unsigned char*)list, n); }
static void set_number(Atom name, long value) { x.XChangeProperty(s.d, s.win, name, XA_CARDINAL, 32, PropModeReplace, (const unsigned char*)&value, 1); }
static void set_string(Atom name, Atom type, const char* text, size_t len) {
    x.XChangeProperty(s.d, s.win, name, type, 8, PropModeReplace, (const unsigned char*)text, (int)len);
}
static void message(Window to, Window about, Atom type, long mask, long a, long b, long c, long d, long e) {
    XEvent m = {.xclient = {.type = ClientMessage, .display = s.d, .window = about, .message_type = type, .format = 32, .data.l = {a, b, c, d, e}}};
    x.XSendEvent(s.d, to, False, mask, &m);
}

static int fail_quietly(Display* d, XErrorEvent* e) {
    (void)d, (void)e;
    return 0; // Windows of other programs go away while we answer them
}
// The display is gone. The program saves and ends in its own order; nothing may be asked of X any more.
static void display_gone(Display* d, void* data) {
    (void)d, (void)data;
    if (!s.dead) say(SAID_QUIT, 0);
    s.dead = true;
}
static int display_going(Display* d) {
    display_gone(d, NULL);
    return 0;
}

// ---- Screens and frames

static void read_screens(void) {
    s.screen_n = 0;
    s.rate = 0;
    if (s.randr < 0) return;
    XRRScreenResources* all = x.XRRGetScreenResourcesCurrent(s.d, s.root);
    if (!all) return;
    for (int i = 0; i < all->ncrtc && s.screen_n < 16; i++) {
        XRRCrtcInfo* c = x.XRRGetCrtcInfo(s.d, all, all->crtcs[i]);
        if (!c) continue;
        for (int k = 0; k < all->nmode && c->mode != None; k++) {
            XRRModeInfo* m = &all->modes[k];
            if (m->id != c->mode || !m->hTotal || !m->vTotal) continue;
            double lines = m->vTotal;
            if (m->modeFlags & RR_DoubleScan) lines *= 2;
            if (m->modeFlags & RR_Interlace) lines /= 2;
            s.screens[s.screen_n++] = (Screen_){c->x, c->y, (int)c->width, (int)c->height, (double)m->dotClock / (m->hTotal * lines)};
        }
        x.XRRFreeCrtcInfo(c);
    }
    x.XRRFreeScreenResources(all);
}
double nkw_refresh_rate(void) {
    if (s.rate > 0 || !s.d || s.dead) return s.rate > 0 ? s.rate : 60;
    int at_x = 0, at_y = 0;
    Window child;
    x.XTranslateCoordinates(s.d, s.win, s.root, (int)s.w / 2, (int)s.h / 2, &at_x, &at_y, &child);
    for (int i = 0; i < s.screen_n; i++) {
        Screen_* c = &s.screens[i];
        bool here = at_x >= c->x && at_y >= c->y && at_x < c->x + c->w && at_y < c->y + c->h;
        if (here || s.rate == 0) s.rate = c->rate;
        if (here) break;
    }
    if (!(s.rate >= 10 && s.rate <= 1000)) s.rate = 60;
    return s.rate;
}
static uint64_t frame_ns(void) { return (uint64_t)(SECOND / nkw_refresh_rate()); }

// Has the display say when its next picture begins.
static void ask_tick(void) {
#ifdef WITH_PRESENT
    if (!s.present || s.ticking) return;
    s.ticking = true;
    x.xcb_present_notify_msc(s.present, (xcb_window_t)s.win, ++s.serial, s.msc + 1, 0, 0);
    x.xcb_flush(s.present);
#endif
}
static bool has_ticks(void) {
#ifdef WITH_PRESENT
    return s.present != NULL;
#else
    return false;
#endif
}
static void read_ticks(void) {
#ifdef WITH_PRESENT
    if (!s.present) return;
    xcb_generic_event_t* e;
    while ((e = x.xcb_poll_for_event(s.present))) {
        xcb_present_generic_event_t* g = (void*)e;
        if ((e->response_type & 0x7f) == XCB_GE_GENERIC && g->extension == s.present_code && g->evtype == XCB_PRESENT_COMPLETE_NOTIFY) {
            xcb_present_complete_notify_event_t* c = (void*)e;
            if (c->kind == XCB_PRESENT_COMPLETE_KIND_NOTIFY_MSC && c->serial == s.serial) {
                s.msc = c->msc;
                s.ticking = false;
                if (s.pending) s.due = true;
            }
        }
        free(e);
    }
    if (x.xcb_connection_has_error(s.present)) {
        x.xcb_disconnect(s.present);
        s.present = NULL;
    }
#endif
}
static void start_ticks(void) {
#ifdef WITH_PRESENT
    s.present = NULL;
    if (!x.xcb_present_id) return;
    xcb_connection_t* c = x.xcb_connect(NULL, NULL);
    const xcb_query_extension_reply_t* has = x.xcb_connection_has_error(c) ? NULL : x.xcb_get_extension_data(c, x.xcb_present_id);
    if (!has || !has->present) {
        x.xcb_disconnect(c);
        return;
    }
    s.present = c, s.present_code = has->major_opcode, s.msc = 0, s.ticking = false;
    x.xcb_present_select_input(c, x.xcb_generate_id(c), (xcb_window_t)s.win, XCB_PRESENT_EVENT_MASK_COMPLETE_NOTIFY);
    x.xcb_flush(c);
#endif
}
void nkw_request_redraw(void) {
    if (!s.d || s.pending) return;
    uint64_t now = nkw_now();
    s.pending = true;
    s.asked_at = now;
    // From rest the first frame goes at once; after that the display sets the pace
    if (now - s.last_frame > frame_ns() * 3 / 2) s.due = true;
    ask_tick();
}

static void read_scale(void) {
    Atom type;
    size_t n;
    char* all = property(s.root, XA_RESOURCE_MANAGER, false, 8, 1024 * 1024, &type, &n);
    double dpi = 96;
    for (char* line = all; line && *line;) {
        if (!strncmp(line, "Xft.dpi:", 8)) dpi = strtod(line + 8, NULL);
        line = strchr(line, '\n');
        if (line) line++;
    }
    if (all) x.XFree(all);
    double scale = dpi / 96;
    s.scale = scale >= 1 && scale <= 8 ? scale : 1;
}
static void tell_size(uint32_t kind) {
    nkw_push(&(Said){.kind = kind, .a = s.w, .b = s.h, .x = s.scale}, NULL, 0);
    nkw_request_redraw();
}
static void tell_covered(void) {
    bool now = !s.mapped || s.hidden || s.covered;
    if (now == s.told_covered) return;
    s.told_covered = now;
    say(SAID_COVERED, now);
}
static void read_state(void) {
    Atom type;
    size_t n;
    Atom* all = property(s.win, A(_NET_WM_STATE), false, 32, 4096, &type, &n);
    s.full = s.hidden = false;
    for (size_t i = 0; all && type == XA_ATOM && i < n / sizeof *all; i++) {
        s.full |= all[i] == A(_NET_WM_STATE_FULLSCREEN);
        s.hidden |= all[i] == A(_NET_WM_STATE_HIDDEN);
    }
    if (all) x.XFree(all);
    tell_covered();
}

// ---- Keys

static size_t utf8_of(uint32_t c, char* out) {
    if (c < 0x80) return out[0] = (char)c, 1;
    if (c < 0x800) return out[0] = (char)(0xc0 | c >> 6), out[1] = (char)(0x80 | (c & 63)), 2;
    if (c < 0x10000) return out[0] = (char)(0xe0 | c >> 12), out[1] = (char)(0x80 | (c >> 6 & 63)), out[2] = (char)(0x80 | (c & 63)), 3;
    return out[0] = (char)(0xf0 | c >> 18), out[1] = (char)(0x80 | (c >> 12 & 63)), out[2] = (char)(0x80 | (c >> 6 & 63)), out[3] = (char)(0x80 | (c & 63)), 4;
}
// What a key symbol types; 0 for one that types nothing.
static size_t typed(KeySym k, char out[8]) {
    if ((k >= 0x20 && k <= 0x7e) || (k >= 0xa0 && k <= 0xff)) return utf8_of((uint32_t)k, out);
    if (k >= 0x1000100 && k <= 0x110ffff) return utf8_of((uint32_t)k - 0x1000000, out);
    if (!x.xkb_keysym_to_utf8) return 0;
    int n = x.xkb_keysym_to_utf8((uint32_t)k, out, 8);
    // It counts the NUL; control characters are not text
    return n > 1 && (unsigned char)out[0] >= 0x20 && out[0] != 0x7f ? (size_t)n - 1 : 0;
}
static bool is_dead(KeySym k) { return k >= 0xfe50 && k <= 0xfe93; }
static size_t dead_name(KeySym k, char out[8]) {
    switch (k) {
    case XK_dead_grave: return utf8_of('`', out);
    case XK_dead_acute: return utf8_of(0xb4, out);
    case XK_dead_circumflex: return utf8_of('^', out);
    case XK_dead_tilde: return utf8_of('~', out);
    case XK_dead_macron: return utf8_of(0xaf, out);
    case XK_dead_diaeresis: return utf8_of(0xa8, out);
    case XK_dead_cedilla: return utf8_of(0xb8, out);
    default: return utf8_of(0x25cc, out); // the circle that accents are shown on
    }
}
// The key, as the kernel numbers them, that types nothing but does what the symbol says. The symbol goes before the key's
// place: people put Escape on Caps Lock, and without Num Lock the numbers are arrows.
static uint32_t key_named(KeySym k) {
    static const uint16_t keypad[] = {102, 105, 103, 106, 108, 104, 109, 107, 0, 110, 111}; // from XK_KP_Home on
    if (k >= XK_KP_Home && k <= XK_KP_Delete) return keypad[k - XK_KP_Home];
    if (k >= XK_F1 && k <= XK_F10) return 59 + (uint32_t)(k - XK_F1);
    if (k >= XK_F13 && k <= XK_F24) return 183 + (uint32_t)(k - XK_F13);
    switch (k) {
    case XK_F11: return 87;
    case XK_F12: return 88;
    case XK_Escape: return 1;
    case XK_BackSpace: return 14;
    case XK_Tab: case XK_ISO_Left_Tab: return 15;
    case XK_Return: return 28;
    case XK_KP_Enter: return 96;
    case XK_Control_L: return 29;
    case XK_Control_R: return 97;
    case XK_Shift_L: return 42;
    case XK_Shift_R: return 54;
    case XK_Alt_L: case XK_Meta_L: return 56;
    case XK_Alt_R: case XK_Meta_R: case XK_ISO_Level3_Shift: return 100;
    case XK_Super_L: return 125;
    case XK_Super_R: return 126;
    case XK_Caps_Lock: return 58;
    case XK_Num_Lock: return 69;
    case XK_Home: return 102;
    case XK_Up: return 103;
    case XK_Prior: return 104;
    case XK_Left: return 105;
    case XK_Right: return 106;
    case XK_End: return 107;
    case XK_Down: return 108;
    case XK_Next: return 109;
    case XK_Insert: return 110;
    case XK_Delete: return 111;
    case XK_Menu: return 127;
    default: return 0;
    }
}
static bool names_itself(uint32_t code) {
    return code == 1 || code == 14 || code == 15 || code == 28 || code == 29 || code == 42 || code == 54 || code == 56 || code == 58 ||
           (code >= 59 && code <= 69) || code == 87 || code == 88 || code == 96 || code == 97 || code == 100 || (code >= 102 && code <= 111) ||
           (code >= 125 && code <= 127) || (code >= 183 && code <= 194);
}

// Ctrl does here what Command does on a Mac, and the Super key what Control does.
static void tell_held(unsigned state) {
    uint32_t held = (state & ShiftMask ? 1 : 0) | (state & s.super ? 2 : 0) | (state & s.alt ? 4 : 0) | (state & ControlMask ? 8 : 0);
    if (held == s.held) return;
    s.held = held;
    say(SAID_HELD, held);
}
static void read_modifiers(void) {
    s.alt = x.XkbKeysymToModifiers(s.d, XK_Alt_L);
    s.super = x.XkbKeysymToModifiers(s.d, XK_Super_L) & ~s.alt;
    if (!s.alt) s.alt = Mod1Mask;
}
static KeySym symbol(unsigned code, unsigned group, unsigned level) {
    KeySym k = x.XkbKeycodeToKeysym(s.d, (KeyCode)code, group, level);
    if (k == NoSymbol && group) k = x.XkbKeycodeToKeysym(s.d, (KeyCode)code, 0, level);
    if (k == NoSymbol && level) k = symbol(code, group, 0);
    return k;
}
static void on_key(XKeyEvent* e) {
    bool press = e->type == KeyPress;
    char small[128], *text = small;
    int n = 0;
    KeySym k = NoSymbol;
    s.time = e->time;
    if (press && s.ime && s.ic) {
        Status status = XLookupNone;
        n = x.Xutf8LookupString(s.ic, e, small, sizeof small, &k, &status);
        if (status == XBufferOverflow) {
            int most = n;
            text = malloc((size_t)most);
            n = text ? x.Xutf8LookupString(s.ic, e, text, most, &k, &status) : 0;
        }
        // Composed, not typed with this key
        if (n > 0 && (status == XLookupChars || (status == XLookupBoth && e->keycode == 0))) {
            if ((unsigned char)text[0] >= 0x20) nkw_push(&(Said){.kind = SAID_COMMIT}, text, (uint64_t)n);
            if (text != small) free(text);
            return;
        }
        if (text != small) free(text);
    }
    if (e->keycode < 8 || e->keycode > 255) return;
    x.XLookupString(e, small, sizeof small, &k, NULL);
    uint32_t code = key_named(k), place = e->keycode - 8;
    bool modifier = code == 29 || code == 97 || code == 42 || code == 54 || code == 56 || code == 100 || code == 125 || code == 126;
    if (!modifier) tell_held(e->state);
    if (!code) code = names_itself(place) ? 0 : place;

    unsigned group = XkbGroupForCoreState(e->state), shift = e->state & ShiftMask ? 1 : 0;
    KeySym bare = symbol(e->keycode, group, 0), shifted = symbol(e->keycode, group, shift);
    if (e->state & ControlMask && bare > 0x7e)
        // A shortcut goes by the letter that another layout of the person has there
        for (unsigned g = 0; g < 4; g++) {
            KeySym other = x.XkbKeycodeToKeysym(s.d, (KeyCode)e->keycode, g, 0);
            if (other >= 'a' && other <= 'z') {
                bare = other, shifted = symbol(e->keycode, g, shift);
                break;
            }
        }
    char out[32];
    size_t at = 0;
    if (!is_dead(k)) at += typed(k, out);
    out[at++] = 0;
    if (!is_dead(shifted)) at += typed(shifted, out + at);
    out[at++] = 0;
    at += is_dead(bare) ? dead_name(bare, out + at) : typed(bare, out + at);
    out[at++] = 0;
    uint32_t again = press && s.down[e->keycode] ? 2 : 0;
    s.down[e->keycode] = press;
    nkw_push(&(Said){.kind = SAID_KEY, .a = code, .b = s.held, .c = (press ? 1 : 0) | again}, out, at);
}

// ---- Input methods

static void tell_composing(void) {
    char* text = malloc(s.composing_n * 4 + 1);
    if (!text) return;
    size_t at = 0, caret = 0;
    for (size_t i = 0; i < s.composing_n; i++) {
        if ((int)i == s.caret) caret = at;
        at += utf8_of((uint32_t)s.composing[i], text + at);
    }
    if (s.caret >= (int)s.composing_n) caret = at;
    nkw_push(&(Said){.kind = SAID_COMPOSING, .a = at > 0, .b = (uint32_t)caret, .c = (uint32_t)caret}, text, at);
    free(text);
}
static void end_composing(bool tell) {
    if (!s.composing_n) return;
    s.composing_n = 0, s.caret = 0;
    if (tell) tell_composing();
}
static int composing_starts(XIC ic, XPointer data, XPointer call) {
    (void)ic, (void)data, (void)call;
    return -1; // As long as it likes
}
static void composing_ends(XIC ic, XPointer data, XPointer call) {
    (void)ic, (void)data, (void)call;
    end_composing(true);
}
static void composing_changes(XIC ic, XPointer data, XPointer call) {
    (void)ic, (void)data;
    XIMPreeditDrawCallbackStruct* c = (void*)call;
    size_t from = c->chg_first < 0 ? 0 : (size_t)c->chg_first, gone = c->chg_length < 0 ? 0 : (size_t)c->chg_length, n = 0;
    if (from > s.composing_n) from = s.composing_n;
    if (gone > s.composing_n - from) gone = s.composing_n - from;
    wchar_t* added = NULL;
    // A text without a string only changes how the old one looks
    if (c->text && !c->text->string.multi_byte && c->text->length) return;
    if (c->text && c->text->length) {
        n = c->text->length;
        added = calloc(n + 1, sizeof *added);
        if (!added) return;
        if (c->text->encoding_is_wchar) memcpy(added, c->text->string.wide_char, n * sizeof *added);
        else {
            size_t got = mbstowcs(added, c->text->string.multi_byte, n);
            n = got == (size_t)-1 ? 0 : got;
        }
    }
    wchar_t* whole = calloc(s.composing_n - gone + n + 1, sizeof *whole);
    if (whole) {
        if (from) memcpy(whole, s.composing, from * sizeof *whole);
        if (n) memcpy(whole + from, added, n * sizeof *whole);
        size_t rest = s.composing_n - from - gone;
        if (rest) memcpy(whole + from + n, s.composing + from + gone, rest * sizeof *whole);
        free(s.composing);
        s.composing = whole, s.composing_n = from + n + rest;
        s.caret = c->caret;
        tell_composing();
    }
    free(added);
}
static void caret_moves(XIC ic, XPointer data, XPointer call) {
    (void)ic, (void)data;
    XIMPreeditCaretCallbackStruct* c = (void*)call;
    if (c->direction != XIMAbsolutePosition) return;
    s.caret = c->position;
    if (s.composing_n) tell_composing();
}
static void open_im(void);
static void im_there(Display* d, XPointer a, XPointer b) {
    (void)d, (void)a, (void)b;
    if (!s.im) open_im();
}
static void im_gone(XIM im, XPointer a, XPointer b) {
    (void)im, (void)a, (void)b;
    // Both are freed already
    s.im = NULL, s.ic = NULL;
    end_composing(true);
    if (!s.waits_for_im) s.waits_for_im = x.XRegisterIMInstantiateCallback(s.d, NULL, NULL, NULL, im_there, NULL);
}
static void place_composing(void) {
    if (!s.ic) return;
    XPoint at = {(short)s.spot_x, (short)s.spot_y};
    XVaNestedList list = x.XVaCreateNestedList(0, XNSpotLocation, &at, NULL);
    x.XSetICValues(s.ic, XNPreeditAttributes, list, NULL);
    x.XFree(list);
}
static XIC new_ic(XIMStyle style) {
    XIMCallback start = {NULL, (XIMProc)(void*)composing_starts}, end = {NULL, (XIMProc)composing_ends};
    XIMCallback draw = {NULL, (XIMProc)composing_changes}, caret = {NULL, (XIMProc)caret_moves};
    XVaNestedList list = NULL;
    if (style & XIMPreeditCallbacks)
        list = x.XVaCreateNestedList(
            0, XNPreeditStartCallback, &start, XNPreeditDoneCallback, &end, XNPreeditDrawCallback, &draw, XNPreeditCaretCallback, &caret, NULL);
    // Without a list its name is where the arguments end
    XIC ic = x.XCreateIC(s.im, XNInputStyle, style, XNClientWindow, s.win, XNFocusWindow, s.win, list ? XNPreeditAttributes : NULL, list, NULL);
    if (list) x.XFree(list);
    return ic;
}
static void open_im(void) {
    x.XSetLocaleModifiers("");
    s.im = x.XOpenIM(s.d, NULL, NULL, NULL);
    if (!s.im) {
        // The one the person asks for does not run yet. Until then accents and Compose, which libX11 does itself
        if (!s.waits_for_im) s.waits_for_im = x.XRegisterIMInstantiateCallback(s.d, NULL, NULL, NULL, im_there, NULL);
        x.XSetLocaleModifiers("@im=none");
        s.im = x.XOpenIM(s.d, NULL, NULL, NULL);
    }
    if (!s.im) return;
    XIMCallback gone = {NULL, im_gone};
    x.XSetIMValues(s.im, XNDestroyCallback, &gone, NULL);
    // By what they can do: shown in our text, or beside it. `None` composes nothing, not even accents
    static const XIMStyle wanted[] = {XIMPreeditCallbacks | XIMStatusNothing, XIMPreeditNothing | XIMStatusNothing, XIMPreeditNone | XIMStatusNone};
    XIMStyles* styles = NULL;
    x.XGetIMValues(s.im, XNQueryInputStyle, &styles, NULL);
    for (int w = 0; w < 3 && !s.ic; w++) {
        bool known = false;
        for (int i = 0; styles && i < styles->count_styles; i++) known |= styles->supported_styles[i] == wanted[w];
        if (known) s.ic = new_ic(wanted[w]);
    }
    if (styles) x.XFree(styles);
    if (s.ic && s.ime && s.focused) {
        x.XSetICFocus(s.ic);
        place_composing();
    }
}
void nkw_set_ime(uint32_t on) {
    if (!s.d || s.dead || s.ime == !!on) return;
    s.ime = on;
    if (!s.ic) return;
    if (on) {
        if (!s.focused) return;
        x.XSetICFocus(s.ic);
        place_composing();
        return;
    }
    char* left = x.XmbResetIC(s.ic);
    if (left) x.XFree(left);
    end_composing(false);
    x.XUnsetICFocus(s.ic);
}
// Under the text, where the list of an input method goes.
void nkw_set_ime_spot(double left, double bottom) {
    int px = (int)lround(left * s.scale), py = (int)lround(bottom * s.scale);
    if (!s.d || s.dead || (px == s.spot_x && py == s.spot_y)) return;
    s.spot_x = px, s.spot_y = py;
    if (s.ime) place_composing();
}

// ---- The pointer

static bool has_fingers(int id) {
    static const char* names[] = {"libinput Tapping Enabled", "Synaptics Off"};
    for (int i = 0; i < 2; i++) {
        Atom name = x.XInternAtom(s.d, names[i], True), type = None;
        int format;
        unsigned long n = 0, left;
        unsigned char* data = NULL;
        if (name == None) continue;
        if (x.XIGetProperty(s.d, id, name, 0, 1, False, AnyPropertyType, &type, &format, &n, &left, &data) == Success && data) x.XFree(data);
        if (type != None) return true;
    }
    return false;
}
// Which axes scroll, and where they stand: they go on while the pointer is over other windows.
static void read_pointing(void) {
    int n = 0;
    XIDeviceInfo* all = x.XIQueryDevice(s.d, XIAllDevices, &n);
    Pointing before[32];
    int before_n = s.pointing_n;
    memcpy(before, s.pointing, sizeof before);
    s.pointing_n = 0;
    for (int i = 0; all && i < n && s.pointing_n < 32; i++) {
        Pointing p = {.id = all[i].deviceid};
        for (int k = 0; k < all[i].num_classes && p.n < 4; k++) {
            if (all[i].classes[k]->type != XIScrollClass) continue;
            XIScrollClassInfo* c = (void*)all[i].classes[k];
            if (c->increment != 0) p.axes[p.n++] = (Axis){.number = c->number, .upright = c->scroll_type == XIScrollTypeVertical, .step = c->increment};
        }
        if (!p.n) continue;
        for (int k = 0; k < all[i].num_classes; k++) {
            if (all[i].classes[k]->type != XIValuatorClass) continue;
            XIValuatorClassInfo* c = (void*)all[i].classes[k];
            for (int j = 0; j < p.n; j++) if (p.axes[j].number == c->number) p.axes[j].last = c->value, p.axes[j].known = true;
        }
        int was = 0;
        while (was < before_n && before[was].id != p.id) was++;
        p.fingers = was < before_n ? before[was].fingers : has_fingers(p.id);
        s.pointing[s.pointing_n++] = p;
    }
    if (all) x.XIFreeDeviceInfo(all);
}
static void tell_wheel(double dx, double dy, bool fingers, double at_x, double at_y) {
    if (dx == 0 && dy == 0) return;
    nkw_push(&(Said){.kind = SAID_WHEEL, .a = fingers, .x = at_x / s.scale, .y = at_y / s.scale, .dx = dx, .dy = dy}, NULL, 0);
}
static void on_motion(XIDeviceEvent* e) {
    Pointing* p = NULL;
    for (int i = 0; i < s.pointing_n; i++) if (s.pointing[i].id == e->sourceid) p = &s.pointing[i];
    double dx = 0, dy = 0, *value = e->valuators.values;
    bool moved = false, scrolled = false;
    for (int i = 0; i < e->valuators.mask_len * 8; i++) {
        if (!XIMaskIsSet(e->valuators.mask, i)) continue;
        double v = *value++;
        Axis* a = NULL;
        for (int k = 0; p && k < p->n; k++) if (p->axes[k].number == i) a = &p->axes[k];
        if (!a) {
            moved = true;
            continue;
        }
        scrolled = true;
        // Down and right are positive there; here it is the content that moves. Fingers give points, a wheel gives notches
        double d = a->known ? (a->last - v) / (p->fingers ? 1 : a->step) : 0;
        a->last = v, a->known = true;
        if (a->upright) dy += d;
        else dx += d;
    }
    if (scrolled) tell_wheel(dx, dy, p->fingers, e->event_x, e->event_y);
    if (moved || !scrolled) nkw_push(&(Said){.kind = SAID_MOVED, .x = e->event_x / s.scale, .y = e->event_y / s.scale}, NULL, 0);
}
static void on_button(XIDeviceEvent* e) {
    static const uint32_t names[] = {0, 0, 2, 1, 0, 0, 0, 0, 3, 4}; // left, middle, right; back, forward
    bool press = e->evtype == XI_ButtonPress;
    int b = e->detail;
    if (b >= 4 && b <= 7) {
        // Those that stand for an axis were told by its motion
        if (press && !(e->flags & XIPointerEmulated)) tell_wheel(b == 6 ? 1 : b == 7 ? -1 : 0, b == 4 ? 1 : b == 5 ? -1 : 0, false, e->event_x, e->event_y);
        return;
    }
    s.buttons += press ? 1 : s.buttons > 0 ? -1 : 0;
    Said said = {.kind = SAID_BUTTON, .a = b > 0 && b < 10 ? names[b] : (uint32_t)b, .c = press, .x = e->event_x / s.scale, .y = e->event_y / s.scale};
    nkw_push(&said, NULL, 0);
    if (!s.buttons && s.left_late) {
        s.left_late = false;
        said.kind = SAID_LEFT;
        nkw_push(&said, NULL, 0);
    }
}
static void on_crossing(XIEnterEvent* e) {
    if (e->mode == XINotifyGrab || e->detail == XINotifyInferior) return;
    bool in = e->evtype == XI_Enter;
    // With a button down everything still comes here
    s.left_late = !in && s.buttons > 0;
    if (in) read_pointing();
    if (!s.left_late) nkw_push(&(Said){.kind = in ? SAID_ENTERED : SAID_LEFT, .x = e->event_x / s.scale, .y = e->event_y / s.scale}, NULL, 0);
}
static void on_input(XGenericEventCookie* c) {
    XIDeviceEvent* e = c->data;
    switch (c->evtype) {
    case XI_Motion: s.time = e->time; on_motion(e); break;
    case XI_ButtonPress: case XI_ButtonRelease: s.time = e->time; on_button(e); break;
    case XI_Enter: case XI_Leave: on_crossing(c->data); break;
    case XI_HierarchyChanged: case XI_DeviceChanged: read_pointing(); break;
#ifdef XI_GesturePinchBegin
    case XI_GesturePinchBegin: s.pinch = 1; break;
    case XI_GesturePinchUpdate: {
        XIGesturePinchEvent* p = c->data;
        if (p->scale <= 0) break;
        nkw_push(&(Said){.kind = SAID_PINCH, .x = p->event_x / s.scale, .y = p->event_y / s.scale, .dx = p->scale / s.pinch - 1}, NULL, 0);
        s.pinch = p->scale;
        break;
    }
#endif
    default: break;
    }
}

void nkw_set_cursor(uint32_t icon) {
    // In the order of `CursorIcon`: the name of today, one that old themes have, one that X itself has
    static const struct { const char *name, *old; unsigned font; } looks[] = {
        {"default", "left_ptr", 68}, {"pointer", "hand2", 60}, {"grab", "openhand", 58}, {"grabbing", "closedhand", 52}, {"crosshair", "cross", 34},
        {"text", "xterm", 152}, {"move", "fleur", 52}, {"nwse-resize", "bottom_right_corner", 14}, {"nesw-resize", "bottom_left_corner", 12},
        {"ns-resize", "sb_v_double_arrow", 116}, {"ew-resize", "sb_h_double_arrow", 108}};
    if (!s.d || s.dead || icon >= sizeof looks / sizeof *looks || s.cursor == (int)icon) return;
    s.cursor = (int)icon;
    if (!s.cursors[icon] && x.XcursorLibraryLoadCursor) {
        s.cursors[icon] = x.XcursorLibraryLoadCursor(s.d, looks[icon].name);
        if (!s.cursors[icon]) s.cursors[icon] = x.XcursorLibraryLoadCursor(s.d, looks[icon].old);
    }
    if (!s.cursors[icon]) s.cursors[icon] = x.XCreateFontCursor(s.d, looks[icon].font);
    x.XDefineCursor(s.d, s.win, s.cursors[icon]);
}

// ---- What other programs copied

typedef struct { int type; Window window; Atom a, b, into; } Expected;
static Bool is_expected(Display* d, XEvent* e, XPointer data) {
    (void)d;
    Expected* w = (void*)data;
    if (e->type != w->type) return False;
    // Another property: the late answer of who was given up
    if (w->type == SelectionNotify)
        return e->xselection.requestor == w->window && e->xselection.selection == w->a && e->xselection.target == w->b &&
               (e->xselection.property == None || e->xselection.property == w->into);
    return e->xproperty.window == w->window && e->xproperty.atom == w->a && e->xproperty.state == PropertyNewValue;
}
static bool wait_for(Expected w, uint64_t until, XEvent* e) {
    uint64_t patience = nkw_now() + PATIENCE;
    if (patience < until) until = patience;
    while (!s.dead) {
        if (x.XCheckIfEvent(s.d, e, is_expected, (XPointer)&w)) return true;
        uint64_t now = nkw_now();
        if (s.dead || now >= until) return false;
        struct pollfd p = {ConnectionNumber(s.d), POLLIN, 0};
        poll(&p, 1, (int)((until - now) / 1000000) + 1);
    }
    return false;
}
static Atom atom(const char* name) { return x.XInternAtom(s.d, name, False); }
// The property to ask for something in. Who was cut off may still write to the one it had, so the next is another.
static Atom landing(const char* kind) {
    char name[32];
    snprintf(name, sizeof name, "%s_%u", kind, s.cut_off % 16);
    return atom(name);
}
// What was put into a property of the window, whole or in pieces. The caller frees it. NULL when there is nothing, not all
// of it by `until`, or more than `most`, which sets `large`.
static uint8_t* received(Atom name, size_t most, uint64_t until, size_t* len, bool* large) {
    Atom type;
    size_t n;
    *len = 0;
    uint8_t *data = property(s.win, name, true, 8, most, &type, &n), *out = NULL;
    if (n == SIZE_MAX) return *large = true, NULL;
    if (type != A(INCR)) {
        if (type != None && data && (out = malloc(n + 1))) {
            memcpy(out, data, n);
            out[n] = 0;
            *len = n;
        }
        if (data) x.XFree(data);
        return out;
    }
    if (data) x.XFree(data);
    size_t room = 0;
    XEvent e;
    while (nkw_now() < until && wait_for((Expected){PropertyNotify, s.win, name, None, None}, until, &e)) {
        data = property(s.win, name, true, 8, most - *len, &type, &n);
        // The event told of a piece that was taken already
        if (type == None) continue;
        bool more = n > 0;
        if (more && n > most - *len) *large = true;
        else if (more) {
            if (*len + n + 1 > room) {
                room = (*len + n) * 2 + 1;
                uint8_t* bigger = realloc(out, room);
                if (!bigger) *large = true;
                else out = bigger;
            }
            if (!*large) {
                memcpy(out + *len, data, n);
                out[*len += n] = 0;
            }
        }
        if (data) x.XFree(data);
        if (!more) return out;
        if (*large) break;
    }
    s.cut_off++;
    free(out);
    *len = 0;
    return NULL;
}
static uint8_t* fetch(Atom kind, size_t most, size_t* len, bool* large) {
    *len = 0;
    if (!s.d || s.dead) return NULL;
    for (int i = 0; i < s.copied_n; i++) {
        Copied* c = &s.copied[i];
        if (c->kind != kind) continue;
        size_t n = c->block->len;
        if (n > most) return *large = true, NULL;
        uint8_t* out = malloc(n + 1);
        if (!out) return NULL;
        memcpy(out, c->block->bytes, n);
        out[n] = 0;
        *len = n;
        return out;
    }
    Window owner = s.copied_n ? None : x.XGetSelectionOwner(s.d, s.clipboard);
    uint64_t now = nkw_now();
    if (!s.give_until) s.giver = owner, s.give_until = now + WHOLE;
    if (owner != s.giver || now >= s.give_until) return NULL;
    if (owner == None || (owner == s.silent && now - s.silent_at < 2 * PATIENCE)) return NULL;
    uint32_t cut_off = s.cut_off;
    uint8_t* got = NULL;
    Atom into = landing("NAPKIN_IN");
    XEvent e;
    x.XDeleteProperty(s.d, s.win, into);
    x.XConvertSelection(s.d, s.clipboard, kind, into, s.win, s.time);
    if (!wait_for((Expected){SelectionNotify, s.win, s.clipboard, kind, into}, s.give_until, &e)) s.cut_off++;
    else if (e.xselection.property != None) got = received(into, most, s.give_until, len, large);
    now = nkw_now();
    if (s.cut_off != cut_off && !*large) s.silent = owner, s.silent_at = now;
    return got;
}

static int hex(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }
char* nkw_paths(const char* list, size_t len, size_t* bytes, uint32_t* count) {
    char* out = malloc(len + 1);
    char here[256] = "";
    gethostname(here, sizeof here - 1);
    *bytes = 0, *count = 0;
    for (size_t at = 0; out && at < len;) {
        size_t end = at;
        while (end < len && list[end] != '\n' && list[end] != '\r' && list[end]) end++;
        const char *p = list + at, *stop = list + end;
        at = end + 1;
        if (stop - p < 8 || strncmp(p, "file://", 7)) continue;
        p += 7;
        const char* path = memchr(p, '/', (size_t)(stop - p));
        size_t host = path ? (size_t)(path - p) : 0;
        if (!path || (host && !(host == 9 && !strncmp(p, "localhost", 9)) && !(host == strlen(here) && !strncmp(p, here, host)))) continue;
        size_t from = *bytes, to = from;
        for (p = path; p < stop; p++) {
            char c = *p;
            if (c == '%' && stop - p > 2 && hex(p[1]) >= 0 && hex(p[2]) >= 0) c = (char)(hex(p[1]) << 4 | hex(p[2])), p += 2;
            if (!c) break;
            out[to++] = c;
        }
        if (p < stop) continue; // A NUL in it: no path of any file
        out[to++] = 0;
        *bytes = to;
        ++*count;
    }
    return out;
}

enum { CLIP_TEXT, CLIP_CARDS, CLIP_FILES, CLIP_PNG };
static const char CARDS[] = "io.github.rassul-red.napkin-canvas.cards";
// What is copied, and its length. `len` is `UINT64_MAX` for more than `most`. Good until the next call.
const uint8_t* nkw_paste(uint32_t what, uint64_t most, uint64_t* len) {
    static uint8_t* held;
    free(held);
    held = NULL;
    *len = 0;
    if (!s.d || s.dead) return NULL;
    size_t n = 0;
    bool large = false;
    if (what == CLIP_TEXT) {
        held = fetch(A(UTF8_STRING), MOST_TEXT, &n, &large);
        if (!held && !large) held = fetch(atom("text/plain;charset=utf-8"), MOST_TEXT, &n, &large);
        if (!held && !large && (held = fetch(XA_STRING, MOST_TEXT, &n, &large))) {
            // Latin-1
            char* wide = malloc(n * 2 + 1);
            size_t to = 0;
            for (size_t i = 0; wide && i < n; i++) to += utf8_of(held[i], wide + to);
            free(held);
            held = (uint8_t*)wide, n = wide ? to : 0;
        }
    } else if (what == CLIP_CARDS) held = fetch(atom(CARDS), MOST_TEXT, &n, &large);
    else if (what == CLIP_PNG) held = fetch(atom("image/png"), most, &n, &large);
    else {
        uint8_t* list = fetch(atom("text/uri-list"), MOST_TEXT, &n, &large);
        uint32_t count;
        size_t bytes = 0;
        if (list) held = (uint8_t*)nkw_paths((char*)list, n, &bytes, &count);
        free(list);
        n = bytes;
    }
    *len = large ? UINT64_MAX : n;
    return held;
}

// ---- What is copied here

static void let_block_go(Block* b) { if (b && !--b->refs) free(b); }
static void forget_copied(void) {
    for (int i = 0; i < s.copied_n; i++) let_block_go(s.copied[i].block);
    s.copied_n = 0;
}
static bool add_copied(const Atom* kinds, int n, const uint8_t* bytes, size_t len) {
    Block* b = s.copied_n + n > 8 ? NULL : malloc(sizeof *b + len);
    if (!b) return false;
    memcpy(b->bytes, bytes, len);
    b->refs = (uint32_t)n, b->len = len;
    for (int i = 0; i < n; i++) s.copied[s.copied_n++] = (Copied){kinds[i], b};
    return true;
}
static bool add_text(const uint8_t* bytes, size_t len) {
    return add_copied((Atom[]){A(UTF8_STRING), atom("text/plain;charset=utf-8"), atom("text/plain"), A(TEXT)}, 4, bytes, len);
}
static void drop_sending(Sending** at) {
    Sending* gone = *at;
    *at = gone->next;
    bool others = false;
    for (Sending* n = s.sending; n; n = n->next) others |= n->to == gone->to;
    if (!others) x.XSelectInput(s.d, gone->to, NoEventMask);
    let_block_go(gone->block);
    free(gone);
}
// A program that never takes its next piece would keep the memory for good.
static void drop_stalled(void) {
    for (Sending** p = &s.sending; *p;) if (nkw_now() - (*p)->since > 5 * PATIENCE) drop_sending(p); else p = &(*p)->next;
}
uint32_t nkw_copy(uint32_t what, const uint8_t* bytes, uint64_t len, const uint8_t* text, uint64_t text_len) {
    if (!s.d || s.dead) return 0;
    drop_stalled();
    forget_copied();
    bool ok = what == CLIP_TEXT ? add_text(bytes, len) : add_copied((Atom[]){atom(what == CLIP_CARDS ? CARDS : "image/png")}, 1, bytes, len);
    if (ok && text_len) ok = add_text(text, text_len);
    if (ok) {
        x.XSetSelectionOwner(s.d, s.clipboard, s.win, s.time);
        ok = x.XGetSelectionOwner(s.d, s.clipboard) == s.win;
        s.copied_at = s.time;
    }
    if (!ok) forget_copied();
    return ok;
}
// For tests: another selection than the clipboard.
void nkw_use_clipboard(const char* name) {
    free(s.clipboard_name);
    s.clipboard_name = strdup(name);
    if (s.d) s.clipboard = atom(name);
}

static bool send_whole(Window to, Atom kind, Atom name, Block* b) {
    // Asked again into the same place, the program has given up what it was being sent there
    for (Sending** p = &s.sending; *p;) if ((*p)->to == to && (*p)->property == name) drop_sending(p); else p = &(*p)->next;
    if (b->len <= PIECE) {
        x.XChangeProperty(s.d, to, name, kind, 8, PropModeReplace, b->bytes, (int)b->len);
        return true;
    }
    drop_stalled();
    int under_way = 0;
    for (Sending* n = s.sending; n; n = n->next) under_way++;
    Sending* n = under_way < MOST_SENDING ? calloc(1, sizeof *n) : NULL;
    if (!n) return false;
    b->refs++;
    n->to = to, n->property = name, n->kind = kind, n->block = b, n->since = nkw_now(), n->next = s.sending;
    s.sending = n;
    long size = (long)b->len;
    x.XSelectInput(s.d, to, PropertyChangeMask);
    x.XChangeProperty(s.d, to, name, A(INCR), 32, PropModeReplace, (unsigned char*)&size, 1);
    return true;
}
static void send_next(XPropertyEvent* e) {
    for (Sending** p = &s.sending; *p; p = &(*p)->next) {
        Sending* n = *p;
        if (n->to != e->window || n->property != e->atom) continue;
        size_t left = n->block->len - n->at, now = left < PIECE ? left : PIECE;
        x.XChangeProperty(s.d, n->to, n->property, n->kind, 8, PropModeReplace, n->block->bytes + n->at, (int)now);
        n->at += now, n->since = nkw_now();
        if (!now) drop_sending(p);
        return;
    }
}
static bool give(Window to, Atom kind, Atom name) {
    if (kind == A(TARGETS)) {
        Atom all[12] = {A(TARGETS), A(TIMESTAMP), A(MULTIPLE), A(SAVE_TARGETS)};
        int n = 4;
        for (int i = 0; i < s.copied_n; i++) all[n++] = s.copied[i].kind;
        x.XChangeProperty(s.d, to, name, XA_ATOM, 32, PropModeReplace, (unsigned char*)all, n);
        return true;
    }
    if (kind == A(TIMESTAMP)) {
        long at = (long)s.copied_at;
        x.XChangeProperty(s.d, to, name, XA_INTEGER, 32, PropModeReplace, (unsigned char*)&at, 1);
        return true;
    }
    for (int i = 0; i < s.copied_n; i++) if (s.copied[i].kind == kind) return send_whole(to, kind, name, s.copied[i].block);
    return false;
}
static void on_asked(XSelectionRequestEvent* e) {
    Atom name = e->property == None ? e->target : e->property;
    bool ok = false;
    if (e->selection == s.clipboard && s.copied_n) {
        if (e->target == A(MULTIPLE)) {
            Atom type;
            size_t n;
            Atom* pairs = property(e->requestor, name, false, 32, MOST_SENDING * 2 * 4, &type, &n);
            if (pairs && type == A(ATOM_PAIR) && n % (2 * sizeof *pairs) == 0) {
                n /= sizeof *pairs;
                for (size_t i = 0; i < n; i += 2) if (!give(e->requestor, pairs[i], pairs[i + 1])) pairs[i + 1] = None;
                x.XChangeProperty(s.d, e->requestor, name, A(ATOM_PAIR), 32, PropModeReplace, (unsigned char*)pairs, (int)n);
                ok = true;
            }
            if (pairs) x.XFree(pairs);
        } else ok = give(e->requestor, e->target, name);
    }
    XEvent answer = {.xselection = {
        .type = SelectionNotify, .display = s.d, .requestor = e->requestor, .selection = e->selection, .target = e->target, .property = ok ? name : None, .time = e->time}};
    x.XSendEvent(s.d, e->requestor, False, NoEventMask, &answer);
}
static void on_event(XEvent* e);
// What was copied would end with the program: a clipboard manager, if one runs, takes it over.
static void hand_over(void) {
    if (!s.copied_n || s.clipboard != A(CLIPBOARD) || x.XGetSelectionOwner(s.d, A(CLIPBOARD_MANAGER)) == None) return;
    x.XConvertSelection(s.d, A(CLIPBOARD_MANAGER), A(SAVE_TARGETS), None, s.win, s.time);
    uint64_t until = nkw_now() + SECOND;
    while (!s.dead && nkw_now() < until) {
        while (x.XPending(s.d)) {
            XEvent e;
            x.XNextEvent(s.d, &e);
            if (e.type == SelectionNotify && e.xselection.selection == A(CLIPBOARD_MANAGER)) return;
            if (e.type == SelectionRequest || e.type == PropertyNotify) on_event(&e);
        }
        struct pollfd p = {ConnectionNumber(s.d), POLLIN, 0};
        poll(&p, 1, 50);
    }
}

// ---- What is dragged here (XDND 5)

static void end_drag(void) {
    // Its list may still come, and is not that of the next
    if (s.drag_asked && !s.drag_there) s.cut_off++;
    free(s.drag_paths);
    s.drag_paths = NULL, s.drag = None, s.drag_bytes = 0, s.drag_count = 0;
    s.drag_files = s.drag_asked = s.drag_there = s.drag_dropped = false;
}
static void finish_drop(void) {
    if (s.drag_count) nkw_push(&(Said){.kind = SAID_DROPPED, .x = s.drag_x, .y = s.drag_y}, s.drag_paths, s.drag_bytes);
    else say(SAID_HOVER_LEFT, 0);
    message(s.drag, s.drag, A(XdndFinished), NoEventMask, (long)s.win, s.drag_count ? 1 : 0, s.drag_count ? (long)A(XdndActionCopy) : None, 0, 0);
    end_drag();
}
static void tell_hover(void) {
    if (s.drag_count) nkw_push(&(Said){.kind = SAID_HOVER, .a = s.drag_count, .x = s.drag_x, .y = s.drag_y}, NULL, 0);
}
static void on_drag(XClientMessageEvent* e) {
    long* l = e->data.l;
    if (e->message_type == A(XdndEnter)) {
        end_drag();
        s.drag = (Window)l[0];
        Atom files = atom("text/uri-list"), type;
        size_t n = sizeof(Atom[3]);
        Atom *list = NULL, few[3] = {(Atom)l[2], (Atom)l[3], (Atom)l[4]};
        if (l[1] & 1) list = property(s.drag, A(XdndTypeList), false, 32, 4096, &type, &n);
        for (size_t i = 0; i < n / sizeof(Atom) && (list || !(l[1] & 1)); i++) s.drag_files |= (list ? list[i] : few[i]) == files;
        if (list) x.XFree(list);
        return;
    }
    if (s.drag == None || (Window)l[0] != s.drag) return;
    if (e->message_type == A(XdndPosition)) {
        int at_x = 0, at_y = 0;
        Window child;
        x.XTranslateCoordinates(s.d, s.root, s.win, (int)(l[2] >> 16 & 0xffff), (int)(l[2] & 0xffff), &at_x, &at_y, &child);
        s.drag_x = at_x / s.scale, s.drag_y = at_y / s.scale;
        bool good = s.drag_files && (!s.drag_there || s.drag_count);
        message(s.drag, s.drag, A(XdndStatus), NoEventMask, (long)s.win, good ? 3 : 2, 0, 0, good ? (long)A(XdndActionCopy) : None);
        // How many there are is only in the list itself
        if (s.drag_files && !s.drag_asked) {
            s.drag_asked = true;
            s.drag_into = landing("NAPKIN_DROPPED");
            x.XDeleteProperty(s.d, s.win, s.drag_into);
            x.XConvertSelection(s.d, A(XdndSelection), atom("text/uri-list"), s.drag_into, s.win, (Time)l[3]);
        }
        tell_hover();
    } else if (e->message_type == A(XdndLeave)) {
        if (s.drag_count) say(SAID_HOVER_LEFT, 0);
        end_drag();
    } else if (e->message_type == A(XdndDrop)) {
        if (s.drag_there || !s.drag_asked) finish_drop();
        else s.drag_dropped = true;
    }
}
static void on_dragged_list(XSelectionEvent* e) {
    size_t n = 0;
    bool large = false;
    if (e->property != None && e->property != s.drag_into) return;
    uint8_t* list = e->property == None ? NULL : received(s.drag_into, MOST_TEXT, nkw_now() + WHOLE, &n, &large);
    if (s.drag != None && s.drag_asked && !s.drag_there) {
        if (list) s.drag_paths = nkw_paths((char*)list, n, &s.drag_bytes, &s.drag_count);
        s.drag_there = true;
        if (s.drag_dropped) finish_drop();
        else tell_hover();
    }
    free(list);
}

// ---- Events

static void on_focus(XFocusChangeEvent* e) {
    if (e->mode == NotifyGrab || e->mode == NotifyUngrab || e->detail == NotifyPointer || e->detail == NotifyPointerRoot || e->detail == NotifyInferior) return;
    bool in = e->type == FocusIn;
    if (in == s.focused) return;
    s.focused = in;
    memset(s.down, 0, sizeof s.down);
    if (in) {
        XkbStateRec now;
        if (x.XkbGetState(s.d, XkbUseCoreKbd, &now) == Success) tell_held(now.mods);
        if (s.ic && s.ime) {
            x.XSetICFocus(s.ic);
            place_composing();
        }
    } else {
        tell_held(0);
        if (s.ic && s.ime) x.XUnsetICFocus(s.ic);
    }
    say(SAID_FOCUS, in);
}
static void on_event(XEvent* e) {
    bool key = e->type == KeyPress || e->type == KeyRelease;
    if ((!key || s.ime) && x.XFilterEvent(e, None)) return;
    if (e->type == s.xkb) {
        XkbEvent* k = (XkbEvent*)e;
        if (k->any.xkb_type == XkbStateNotify) {
            if (s.focused) tell_held(k->state.mods);
        } else {
            if (k->any.xkb_type == XkbMapNotify) x.XkbRefreshKeyboardMapping(&k->map);
            read_modifiers();
        }
        return;
    }
    if (s.randr >= 0 && e->type == s.randr + RRScreenChangeNotify) {
        x.XRRUpdateConfiguration(e);
        read_screens();
        return;
    }
    switch (e->type) {
    case KeyPress: case KeyRelease: on_key(&e->xkey); break;
    case GenericEvent:
        if (e->xcookie.extension == s.xi && x.XGetEventData(s.d, &e->xcookie)) {
            on_input(&e->xcookie);
            x.XFreeEventData(s.d, &e->xcookie);
        }
        break;
    case FocusIn: case FocusOut: on_focus(&e->xfocus); break;
    case MappingNotify:
        x.XRefreshKeyboardMapping(&e->xmapping);
        read_modifiers();
        break;
    case ConfigureNotify:
        if (e->xconfigure.window != s.win) break;
        s.rate = 0;
        if (s.w == (uint32_t)e->xconfigure.width && s.h == (uint32_t)e->xconfigure.height) break;
        s.w = (uint32_t)e->xconfigure.width, s.h = (uint32_t)e->xconfigure.height;
        tell_size(SAID_SIZE);
        break;
    case DestroyNotify:
        if (e->xdestroywindow.window == s.win) say(SAID_QUIT, 0);
        break;
    case MapNotify: case UnmapNotify:
        if (e->xany.window != s.win) break;
        s.mapped = e->type == MapNotify;
        tell_covered();
        if (s.mapped) nkw_request_redraw();
        break;
    case VisibilityNotify:
        s.covered = e->xvisibility.state == VisibilityFullyObscured;
        tell_covered();
        break;
    case Expose:
        if (e->xexpose.count == 0) nkw_request_redraw();
        break;
    case PropertyNotify:
        if (e->xproperty.window == s.win) {
            if (e->xproperty.atom == A(_NET_WM_STATE)) read_state();
        } else if (e->xproperty.window == s.root) {
            if (e->xproperty.atom != XA_RESOURCE_MANAGER) break;
            double was = s.scale;
            read_scale();
            if (s.scale != was) tell_size(SAID_SCALE);
        } else if (e->xproperty.state == PropertyDelete) send_next(&e->xproperty);
        break;
    case SelectionRequest: on_asked(&e->xselectionrequest); break;
    case SelectionClear:
        if (e->xselectionclear.selection == s.clipboard) forget_copied();
        break;
    case SelectionNotify:
        if (e->xselection.selection == A(XdndSelection)) on_dragged_list(&e->xselection);
        break;
    case ClientMessage:
        if (e->xclient.message_type != A(WM_PROTOCOLS)) on_drag(&e->xclient);
        else if ((Atom)e->xclient.data.l[0] == A(WM_DELETE_WINDOW)) say(SAID_CLOSE, 0);
        else if ((Atom)e->xclient.data.l[0] == A(_NET_WM_PING)) {
            XEvent back = *e;
            back.xclient.window = s.root;
            x.XSendEvent(s.d, s.root, False, SubstructureNotifyMask | SubstructureRedirectMask, &back);
        }
        break;
    default: break;
    }
}
static void pump(void) {
    uint64_t rung;
    if (read(bell, &rung, sizeof rung) < 0) rung = 0;
    if (atomic_exchange(&woken, false)) {
        bool waits = false;
        for (size_t i = 0; i < s.said_n; i++) waits |= same_kind(&s.said[s.said_from + i], SAID_WOKEN);
        if (!waits) say(SAID_WOKEN, 0);
    }
    if (atomic_exchange(&asked_to_end, false)) say(SAID_QUIT, 0);
    while (!s.dead && x.XPending(s.d) > 0) {
        XEvent e;
        x.XNextEvent(s.d, &e);
        if (!s.dead) on_event(&e);
    }
    read_ticks();
    nkd_pump();
}
uint32_t nkw_next(uint64_t timeout, Said* out) {
    if (!s.d) return 0;
    s.give_until = 0;
    free(s.text);
    s.text = NULL;
    uint64_t start = nkw_now(), deadline = timeout > UINT64_MAX - start ? UINT64_MAX : start + timeout;
    if (!s.said_n) pump();
    while (true) {
        uint64_t now = nkw_now();
        if (!has_ticks() && s.pending && now - s.last_frame >= frame_ns()) s.due = true;
        if (take(now, out)) return 1;
        if (now >= deadline) return 0;
        uint64_t until = deadline;
        if (s.pending) {
            uint64_t late = s.asked_at + REDRAW_FALLBACK, next = s.last_frame + frame_ns();
            if (!has_ticks() && next < late) late = next;
            if (late < until) until = late;
        }
        struct pollfd fds[4] = {{bell, POLLIN, 0}, {s.dead ? -1 : ConnectionNumber(s.d), POLLIN, 0}, {nkd_fd(), POLLIN, 0}, {-1, POLLIN, 0}};
#ifdef WITH_PRESENT
        if (s.present) fds[3].fd = x.xcb_get_file_descriptor(s.present);
#endif
        uint64_t left = until > now ? until - now : 0;
        struct timespec t = {(time_t)(left / SECOND), (long)(left % SECOND)};
        if (until == UINT64_MAX) ppoll(fds, 4, NULL, NULL);
        else ppoll(fds, 4, &t, NULL);
        pump();
    }
}

// ---- The window

static bool open_libraries(void) {
    if (x.tried) return x.whole;
    x.tried = true;
    void *x11 = dlopen("libX11.so.6", RTLD_NOW | RTLD_LOCAL), *xi = dlopen("libXi.so.6", RTLD_NOW | RTLD_LOCAL);
    void *randr = dlopen("libXrandr.so.2", RTLD_NOW | RTLD_LOCAL), *more;
    if (!x11 || !xi) return false;
    bool whole = true;
#define X(name) whole = (x.name = (__typeof__(x.name))dlsym(x11, #name)) && whole;
    X11_CALLS(X)
#undef X
#define X(name) whole = (x.name = (__typeof__(x.name))dlsym(xi, #name)) && whole;
    XI_CALLS(X)
#undef X
    bool screens = randr != NULL;
#define X(name) screens = screens && (x.name = (__typeof__(x.name))dlsym(randr, #name));
    RANDR_CALLS(X)
#undef X
    if (!screens) x.XRRQueryExtension = NULL;
    x.XSetIOErrorExitHandler = (__typeof__(x.XSetIOErrorExitHandler))dlsym(x11, "XSetIOErrorExitHandler");
    if ((more = dlopen("libXcursor.so.1", RTLD_NOW | RTLD_LOCAL))) x.XcursorLibraryLoadCursor = (__typeof__(x.XcursorLibraryLoadCursor))dlsym(more, "XcursorLibraryLoadCursor");
    if ((more = dlopen("libXext.so.6", RTLD_NOW | RTLD_LOCAL))) x.XShapeCombineRectangles = (__typeof__(x.XShapeCombineRectangles))dlsym(more, "XShapeCombineRectangles");
    if ((more = dlopen("libxkbcommon.so.0", RTLD_NOW | RTLD_LOCAL))) x.xkb_keysym_to_utf8 = (__typeof__(x.xkb_keysym_to_utf8))dlsym(more, "xkb_keysym_to_utf8");
#ifdef WITH_PRESENT
    void *xcb = dlopen("libxcb.so.1", RTLD_NOW | RTLD_LOCAL), *present = dlopen("libxcb-present.so.0", RTLD_NOW | RTLD_LOCAL);
    bool ticks = xcb && present;
#define X(lib, name) ticks = ticks && (x.name = (__typeof__(x.name))dlsym(lib, #name));
    X(xcb, xcb_connect) X(xcb, xcb_disconnect) X(xcb, xcb_connection_has_error) X(xcb, xcb_get_file_descriptor) X(xcb, xcb_generate_id)
    X(xcb, xcb_flush) X(xcb, xcb_poll_for_event) X(xcb, xcb_get_extension_data) X(present, xcb_present_select_input) X(present, xcb_present_notify_msc)
    X(present, xcb_present_id)
#undef X
    if (!ticks) x.xcb_present_id = NULL;
#endif
    return x.whole = whole;
}

static const int ENDS[3] = {SIGTERM, SIGINT, SIGHUP};
static void on_signal(int sig) {
    int was = errno;
    atomic_store(&asked_to_end, true);
    ring();
    // A second one ends the program at once
    signal(sig, SIG_DFL);
    errno = was;
}
static void watch_ends(bool on) {
    for (int i = 0; i < 3; i++) {
        struct sigaction ours = {.sa_handler = on_signal, .sa_flags = SA_RESTART};
        if (!on) {
            if (s.before[i].sa_handler != SIG_IGN) sigaction(ENDS[i], &s.before[i], NULL);
            continue;
        }
        sigaction(ENDS[i], NULL, &s.before[i]);
        // Started with `nohup`, say
        if (s.before[i].sa_handler != SIG_IGN) sigaction(ENDS[i], &ours, NULL);
    }
}

static void free_drawer(Drawer d) {
    nkv_free(d.queue);
    nkv_free(d.device);
}
static void end_card(void) {
    nkv_detach();
    s.broken[s.broken_n++] = s.card;
    s.card = (Drawer){0};
}
static void try_later(void) { if (s.tries < MOST_TRIES) s.try_at = nkw_now() + (NEXT_TRY << s.tries++); }
// By the graphics card there is, or the first that can show something in this window; by the CPU without one.
static void start_card(void) {
    s.by_card = false, s.try_at = 0, s.refused = 0, s.taken = 0;
    while (s.broken_n < sizeof s.broken / sizeof *s.broken) {
        if (!s.card.device) s.card.device = nkv_new_device();
        if (!s.card.device) break;
        if (nkv_attach(s.card.device, s.d, s.win)) {
            if (!s.card.queue) s.card.queue = nkv_new_queue(s.card.device);
            nkv_free(s.plain);
            s.plain = 0, s.by_card = true;
            return;
        }
        nkv_pass_over(s.card.device);
        s.losses = s.tries = 0;
        end_card();
    }
    // One that went away may take a while to come back
    if (s.losses) try_later();
    if (!s.cpu.device) s.cpu.device = nkv_new_plain_device(), s.cpu.queue = nkv_new_queue(s.cpu.device);
}
// The card went away: it may come back, but not for ever.
static void lose_card(void) {
    if (++s.losses >= MOST_LOSSES) {
        nkv_pass_over(s.card.device);
        s.losses = s.tries = 0;
    }
    end_card();
    start_card();
}
// It takes no frames, as while a screen sleeps: the CPU draws until it does again.
static void rest_card(void) {
    if (s.tries >= MOST_TRIES) {
        s.losses = MOST_LOSSES;
        return lose_card();
    }
    nkv_detach();
    s.by_card = false, s.refused = 0;
    try_later();
    if (!s.cpu.device) s.cpu.device = nkv_new_plain_device(), s.cpu.queue = nkv_new_queue(s.cpu.device);
}

void nkw_set_title(const char* title, uint64_t len) {
    if (!s.d || s.dead) return;
    set_string(A(_NET_WM_NAME), A(UTF8_STRING), title, len);
    set_string(XA_WM_NAME, A(UTF8_STRING), title, len);
}
uint32_t nkw_can_open(void) {
    if (!open_libraries()) return NO_LIBRARIES;
    Display* d = x.XOpenDisplay(NULL);
    if (d) x.XCloseDisplay(d);
    return d ? OPENED : NO_DISPLAY;
}
uint32_t nkw_open(const Wanted* wanted, const char* title, uint64_t title_len) {
    if (s.d) return OPEN_ALREADY;
    if (!open_libraries()) return NO_LIBRARIES;
    pthread_once(&bell_once, make_bell);
    x.XInitThreads();
    Display* d = x.XOpenDisplay(NULL);
    if (!d) return NO_DISPLAY;
    int major, minor = 4, two = 2, first, error, screen = DefaultScreen(d), depth = DefaultDepth(d, screen);
    Visual* visual = DefaultVisual(d, screen);
    if (!x.XQueryExtension(d, "XInputExtension", &major, &first, &error) || x.XIQueryVersion(d, &two, &minor) != Success || depth < 24 ||
        visual->red_mask != 0xff0000 || visual->blue_mask != 0xff) {
        x.XCloseDisplay(d);
        return NO_DISPLAY;
    }
    char* name = s.clipboard_name;
    memset(&s, 0, sizeof s);
    s.clipboard_name = name;
    s.d = d, s.root = RootWindow(d, screen), s.xi = major, s.cursor = -1, s.told_covered = true;
    x.XSetErrorHandler(fail_quietly);
    x.XSetIOErrorHandler(display_going);
    if (x.XSetIOErrorExitHandler) x.XSetIOErrorExitHandler(d, display_gone, NULL);
#define ATOM_NAME(name) #name,
    char* names[] = {ATOMS(ATOM_NAME)};
    x.XInternAtoms(d, names, ATOM_COUNT, False, s.atoms);
    s.clipboard = s.clipboard_name ? atom(s.clipboard_name) : A(CLIPBOARD);

    // Accents, Compose and input methods go by it
    setlocale(LC_CTYPE, "");
    if (strcmp(nl_langinfo(CODESET), "UTF-8") || !x.XSupportsLocale()) setlocale(LC_CTYPE, "C.UTF-8");

    read_scale();
    double w = wanted->width * s.scale, h = wanted->height * s.scale;
    if (w > DisplayWidth(d, screen)) w = DisplayWidth(d, screen);
    if (h > DisplayHeight(d, screen)) h = DisplayHeight(d, screen);
    s.w = (uint32_t)lround(w), s.h = (uint32_t)lround(h);
    int at_x = (int)lround(wanted->x * s.scale), at_y = (int)lround(wanted->y * s.scale);
    // Resized, what was there stays until the next frame
    XSetWindowAttributes how = {.bit_gravity = NorthWestGravity, .background_pixmap = None, .border_pixel = 0};
    s.win = x.XCreateWindow(d, s.root, at_x, at_y, s.w, s.h, 0, depth, InputOutput, visual, CWBitGravity | CWBackPixmap | CWBorderPixel, &how);
    s.gc = x.XCreateGC(d, s.win, 0, NULL);

    XSizeHints size = {.flags = PMinSize | PSize, .width = (int)s.w, .height = (int)s.h};
    size.min_width = wanted->resizable ? (int)lround(wanted->min_width * s.scale) : (int)s.w;
    size.min_height = wanted->resizable ? (int)lround(wanted->min_height * s.scale) : (int)s.h;
    if (!wanted->resizable) size.flags |= PMaxSize, size.max_width = (int)s.w, size.max_height = (int)s.h;
    if (wanted->placed) size.flags |= USPosition | PPosition, size.x = at_x, size.y = at_y;
    x.XSetWMNormalHints(d, s.win, &size);
    XWMHints hints = {.flags = InputHint | StateHint, .input = !wanted->ignore_mouse, .initial_state = NormalState};
    x.XSetWMHints(d, s.win, &hints);
    XClassHint class = {"napkin-canvas", "napkin-canvas"};
    x.XSetClassHint(d, s.win, &class);
    char host[256] = "";
    if (gethostname(host, sizeof host - 1) == 0) set_string(A(WM_CLIENT_MACHINE), XA_STRING, host, strlen(host));
    set_number(A(_NET_WM_PID), getpid());
    nkw_set_title(title, title_len);
    Atom protocols[] = {A(WM_DELETE_WINDOW), A(_NET_WM_PING)}, version = 5, state[2];
    x.XSetWMProtocols(d, s.win, protocols, 2);
    set_atoms(A(XdndAware), &version, 1);
    int states = 0;
    if (wanted->behind) state[states++] = A(_NET_WM_STATE_BELOW);
    if (wanted->accessory) state[states++] = A(_NET_WM_STATE_SKIP_TASKBAR);
    if (states) set_atoms(A(_NET_WM_STATE), state, states);
    if (!wanted->activate) set_number(A(_NET_WM_USER_TIME), 0);
    if (wanted->transparent) set_number(A(_NET_WM_WINDOW_OPACITY), 0);
    int shape_input = 2, shape_set = 0;
    if (wanted->ignore_mouse && x.XShapeCombineRectangles) x.XShapeCombineRectangles(d, s.win, shape_input, 0, 0, NULL, 0, shape_set, 0);

    x.XSelectInput(d, s.win, KeyPressMask | KeyReleaseMask | FocusChangeMask | StructureNotifyMask | PropertyChangeMask | VisibilityChangeMask | ExposureMask);
    x.XSelectInput(d, s.root, PropertyChangeMask);
    unsigned char pointer[XIMaskLen(XI_LASTEVENT)] = {0}, devices[XIMaskLen(XI_LASTEVENT)] = {0};
    XISetMask(pointer, XI_Motion), XISetMask(pointer, XI_ButtonPress), XISetMask(pointer, XI_ButtonRelease);
    XISetMask(pointer, XI_Enter), XISetMask(pointer, XI_Leave), XISetMask(pointer, XI_DeviceChanged), XISetMask(devices, XI_HierarchyChanged);
#ifdef XI_GesturePinchBegin
    if (two > 2 || minor >= 4) XISetMask(pointer, XI_GesturePinchBegin), XISetMask(pointer, XI_GesturePinchUpdate), XISetMask(pointer, XI_GesturePinchEnd);
#endif
    XIEventMask masks[2] = {{XIAllMasterDevices, sizeof pointer, pointer}, {XIAllDevices, sizeof devices, devices}};
    x.XISelectEvents(d, s.win, masks, 2);
    read_pointing();

    int op, xkb_error, xkb_major = XkbMajorVersion, xkb_minor = XkbMinorVersion;
    s.xkb = -1;
    if (x.XkbQueryExtension(d, &op, &s.xkb, &xkb_error, &xkb_major, &xkb_minor)) {
        x.XkbSetDetectableAutoRepeat(d, True, NULL);
        x.XkbSelectEvents(d, XkbUseCoreKbd, XkbMapNotifyMask | XkbNewKeyboardNotifyMask, XkbMapNotifyMask | XkbNewKeyboardNotifyMask);
        x.XkbSelectEventDetails(d, XkbUseCoreKbd, XkbStateNotify, XkbModifierStateMask, XkbModifierStateMask);
    } else s.xkb = -1;
    read_modifiers();
    s.randr = -1;
    if (x.XRRQueryExtension && x.XRRQueryExtension(d, &s.randr, &error)) x.XRRSelectInput(d, s.root, RRScreenChangeNotifyMask);
    else s.randr = -1;
    read_screens();
    open_im();
    if (wanted->activate) x.XMapRaised(d, s.win);
    else x.XMapWindow(d, s.win);
    x.XSync(d, False);
    start_card();
    start_ticks();
    nkd_start();
    watch_ends(true);
    return OPENED;
}
void nkw_close(void) {
    if (!s.d) return;
    watch_ends(false);
    nkd_stop();
    if (!s.dead) hand_over();
    nkv_detach();
    nkv_free(s.plain);
    for (uint32_t i = 0; i < s.broken_n; i++) free_drawer(s.broken[i]);
    free_drawer(s.card);
    free_drawer(s.cpu);
#ifdef WITH_PRESENT
    if (s.present) x.xcb_disconnect(s.present);
#endif
    if (!s.dead) {
        while (s.sending) drop_sending(&s.sending);
        if (s.waits_for_im) x.XUnregisterIMInstantiateCallback(s.d, NULL, NULL, NULL, im_there, NULL);
        if (s.ic) x.XDestroyIC(s.ic);
        if (s.im) x.XCloseIM(s.im);
        x.XFreeGC(s.d, s.gc);
        x.XDestroyWindow(s.d, s.win);
        x.XCloseDisplay(s.d);
    }
    forget_copied();
    end_drag();
    for (size_t i = 0; i < s.said_n; i++) free(s.said[s.said_from + i].text);
    free(s.said);
    free(s.text);
    free(s.composing);
    char* name = s.clipboard_name;
    memset(&s, 0, sizeof s);
    s.clipboard_name = name;
}
double nkw_metrics(uint32_t* w, uint32_t* h) {
    *w = s.w, *h = s.h;
    return s.d ? s.scale : 1;
}
uint64_t nkw_window_id(void) { return s.win; }
uint64_t nkw_device(void) { return s.by_card ? s.card.device : s.cpu.device; }
uint64_t nkw_queue(void) { return s.by_card ? s.card.queue : s.cpu.queue; }
void nkw_set_theme(uint32_t dark) {
    if (s.d && !s.dead) set_string(A(_GTK_THEME_VARIANT), A(UTF8_STRING), dark ? "dark" : "light", dark ? 4 : 5);
}
uint32_t nkw_is_full(void) { return s.full; }
void nkw_set_full(uint32_t on) {
    if (!s.d || s.dead || s.full == !!on) return;
    message(s.root, s.win, A(_NET_WM_STATE), SubstructureNotifyMask | SubstructureRedirectMask, on ? 1 : 0, (long)A(_NET_WM_STATE_FULLSCREEN), 0, 1, 0);
    x.XFlush(s.d);
}
void nkw_focus(void) {
    if (!s.d || s.dead) return;
    x.XMapRaised(s.d, s.win);
    message(s.root, s.win, A(_NET_ACTIVE_WINDOW), SubstructureNotifyMask | SubstructureRedirectMask, 1, (long)s.time, 0, 0, 0);
    x.XFlush(s.d);
}
// The number its answer comes with; 0 when none could be asked for.
uint64_t nkw_ask(uint32_t save, const char* title, const char* dir, const char* name) {
    uint64_t token = nkw_now();
    return s.d && !s.dead && nkd_ask(s.win, save, title, dir, name, token) ? token : 0;
}

// ---- Frames

static void missed_frame(void) {
    if (!s.refused) s.refused_since = nkw_now();
    s.refused++;
    s.taken = 0;
}

uint64_t nkw_next_frame(uint32_t* w, uint32_t* h) {
    if (!s.d || s.dead || !s.w || !s.h) return 0;
    if (s.by_card && nkv_is_lost(s.card.device)) lose_card();
    else if (s.by_card && s.refused && (s.refused >= (s.tries ? STILL_STALLED : STALLED) || nkw_now() - s.refused_since >= STALL_LIMIT)) rest_card();
    else if (s.try_at && nkw_now() >= s.try_at) start_card();
    if (!s.by_card) {
        if (!s.plain || s.plain_w != s.w || s.plain_h != s.h) {
            nkv_free(s.plain);
            s.plain = nkv_new_texture(s.cpu.device, PX_COLOR, s.w, s.h, 0, 1);
            s.plain_w = s.w, s.plain_h = s.h;
        }
        *w = s.w, *h = s.h;
        return s.plain;
    }
    uint64_t t = nkv_next(s.card.device, s.w, s.h, w, h);
    if (!t) missed_frame();
    return t;
}
void nkw_show_frame(void) {
    if (!s.d || s.dead) return;
    if (s.by_card) {
        if (nkv_show()) {
            s.refused = 0;
            if (++s.taken == TAKES_AGAIN) s.tries = 0;
        } else {
            missed_frame();
            nkw_request_redraw();
        }
        return;
    }
    uint32_t w = 0, h = 0;
    const uint8_t* px = nkv_pixels(s.plain, &w, &h);
    if (!px) return;
    int screen = DefaultScreen(s.d);
    XImage* image = x.XCreateImage(s.d, DefaultVisual(s.d, screen), (unsigned)DefaultDepth(s.d, screen), ZPixmap, 0, (char*)px, w, h, 32, (int)w * 4);
    if (!image) return;
    image->byte_order = LSBFirst;
    x.XPutImage(s.d, s.win, s.gc, image, 0, 0, 0, 0, w, h);
    x.XFlush(s.d);
    image->data = NULL;
    XDestroyImage(image);
}
#else
// Built where the headers of X11 are not installed: everything but the window works.
void nkw_push(const Said* said, const char* text, uint64_t len) { (void)said, (void)text, (void)len; }
char* nkw_paths(const char* list, size_t len, size_t* bytes, uint32_t* count) { return (void)list, (void)len, *bytes = 0, *count = 0, NULL; }
uint32_t nkw_open(const Wanted* wanted, const char* title, uint64_t len) { return (void)wanted, (void)title, (void)len, (void)ring, NOT_BUILT; }
uint32_t nkw_can_open(void) { return NOT_BUILT; }
void nkw_close(void) {}
uint32_t nkw_next(uint64_t timeout, Said* out) { return (void)timeout, (void)out, 0; }
void nkw_text(char* out, uint64_t len) { (void)out, (void)len; }
void nkw_request_redraw(void) {}
double nkw_refresh_rate(void) { return 60; }
double nkw_metrics(uint32_t* w, uint32_t* h) { return *w = 0, *h = 0, 1; }
uint64_t nkw_window_id(void) { return 0; }
uint64_t nkw_device(void) { return 0; }
uint64_t nkw_queue(void) { return 0; }
void nkw_set_title(const char* title, uint64_t len) { (void)title, (void)len; }
void nkw_set_theme(uint32_t dark) { (void)dark; }
uint32_t nkw_is_full(void) { return 0; }
void nkw_set_full(uint32_t on) { (void)on; }
void nkw_focus(void) {}
void nkw_set_ime(uint32_t on) { (void)on; }
void nkw_set_ime_spot(double left, double bottom) { (void)left, (void)bottom; }
void nkw_set_cursor(uint32_t icon) { (void)icon; }
const uint8_t* nkw_paste(uint32_t what, uint64_t most, uint64_t* len) { return (void)what, (void)most, *len = 0, NULL; }
uint32_t nkw_copy(uint32_t what, const uint8_t* bytes, uint64_t len, const uint8_t* text, uint64_t text_len) { return (void)what, (void)bytes, (void)len, (void)text, (void)text_len, 0; }
void nkw_use_clipboard(const char* name) { (void)name; }
// The number its answer comes with; 0 when none could be asked for.
uint64_t nkw_ask(uint32_t save, const char* title, const char* dir, const char* name) { return (void)save, (void)title, (void)dir, (void)name, 0; }
uint64_t nkw_next_frame(uint32_t* w, uint32_t* h) { return *w = 0, *h = 0, 0; }
void nkw_show_frame(void) {}
#endif
#else
typedef int nothing_here;
#endif
