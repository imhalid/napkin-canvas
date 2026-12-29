// The desktop's own dialogs and its theme, asked of xdg-desktop-portal over D-Bus. libdbus is opened by name, and the few
// calls it needs are declared here, so that a build needs no headers of it.
#ifdef __linux__
#include "linux.h"
#include <dlfcn.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct DBusConnection DBusConnection;
typedef struct DBusMessage DBusMessage;
// Larger than libdbus has it
typedef struct { void* room[16]; } Iter;
enum { SESSION = 0, METHOD_ERROR = 3 };
enum { T_BYTE = 'y', T_BOOL = 'b', T_UINT = 'u', T_STRING = 's', T_PATH = 'o', T_ARRAY = 'a', T_VARIANT = 'v', T_ENTRY = 'e' };

#define CALLS(X) \
    X(DBusConnection*, dbus_bus_get_private, (int, void*)) \
    X(const char*, dbus_bus_get_unique_name, (DBusConnection*)) \
    X(void, dbus_bus_add_match, (DBusConnection*, const char*, void*)) \
    X(void, dbus_connection_set_exit_on_disconnect, (DBusConnection*, uint32_t)) \
    X(uint32_t, dbus_connection_get_is_connected, (DBusConnection*)) \
    X(uint32_t, dbus_connection_get_unix_fd, (DBusConnection*, int*)) \
    X(uint32_t, dbus_connection_read_write, (DBusConnection*, int)) \
    X(DBusMessage*, dbus_connection_pop_message, (DBusConnection*)) \
    X(uint32_t, dbus_connection_send, (DBusConnection*, DBusMessage*, uint32_t*)) \
    X(void, dbus_connection_flush, (DBusConnection*)) \
    X(void, dbus_connection_close, (DBusConnection*)) \
    X(void, dbus_connection_unref, (DBusConnection*)) \
    X(DBusMessage*, dbus_message_new_method_call, (const char*, const char*, const char*, const char*)) \
    X(void, dbus_message_unref, (DBusMessage*)) \
    X(int, dbus_message_get_type, (DBusMessage*)) \
    X(uint32_t, dbus_message_get_reply_serial, (DBusMessage*)) \
    X(const char*, dbus_message_get_path, (DBusMessage*)) \
    X(uint32_t, dbus_message_is_signal, (DBusMessage*, const char*, const char*)) \
    X(void, dbus_message_iter_init_append, (DBusMessage*, Iter*)) \
    X(uint32_t, dbus_message_iter_append_basic, (Iter*, int, const void*)) \
    X(uint32_t, dbus_message_iter_open_container, (Iter*, int, const char*, Iter*)) \
    X(uint32_t, dbus_message_iter_close_container, (Iter*, Iter*)) \
    X(uint32_t, dbus_message_iter_init, (DBusMessage*, Iter*)) \
    X(int, dbus_message_iter_get_arg_type, (Iter*)) \
    X(void, dbus_message_iter_get_basic, (Iter*, void*)) \
    X(void, dbus_message_iter_recurse, (Iter*, Iter*)) \
    X(uint32_t, dbus_message_iter_next, (Iter*))
static struct {
    bool tried, whole;
#define X(gives, name, takes) gives (*name) takes;
    CALLS(X)
#undef X
} d;

static struct {
    DBusConnection* bus;
    bool dark;
    uint32_t theme_call, dialog_call;
    char* dialog; // the object that tells the answer
    uint64_t token;
} b;

static const char PORTAL[] = "org.freedesktop.portal.Desktop", DESKTOP[] = "/org/freedesktop/portal/desktop";
static const char SETTINGS[] = "org.freedesktop.portal.Settings", REQUEST[] = "org.freedesktop.portal.Request";
static const char LOOKS[] = "org.freedesktop.appearance", SCHEME[] = "color-scheme";

static bool open_library(void) {
    if (d.tried) return d.whole;
    d.tried = true;
    void* lib = dlopen("libdbus-1.so.3", RTLD_NOW | RTLD_LOCAL);
    bool whole = lib != NULL;
#define X(gives, name, takes) whole = whole && (d.name = (__typeof__(d.name))dlsym(lib, #name));
    CALLS(X)
#undef X
    return d.whole = whole;
}
static void add_string(Iter* i, const char* s) { d.dbus_message_iter_append_basic(i, T_STRING, &s); }
static uint32_t send(DBusMessage* m) {
    uint32_t serial = 0;
    d.dbus_connection_send(b.bus, m, &serial);
    d.dbus_connection_flush(b.bus);
    d.dbus_message_unref(m);
    return serial;
}
static bool next_string(Iter* i, const char* wanted) {
    const char* s = "";
    int type = d.dbus_message_iter_get_arg_type(i);
    if (type == T_STRING) d.dbus_message_iter_get_basic(i, &s);
    d.dbus_message_iter_next(i);
    return type == T_STRING && !strcmp(s, wanted);
}
// 1 is dark, 2 is light and 0 is as the program likes. The older of the two questions wraps its answer twice.
static bool read_scheme(Iter i, bool* dark) {
    while (d.dbus_message_iter_get_arg_type(&i) == T_VARIANT) {
        Iter in;
        d.dbus_message_iter_recurse(&i, &in);
        i = in;
    }
    uint32_t v = 0;
    if (d.dbus_message_iter_get_arg_type(&i) != T_UINT) return false;
    d.dbus_message_iter_get_basic(&i, &v);
    *dark = v == 1;
    return true;
}
// `path` is NULL when the person chose none, and empty when there was no dialog.
static void close_dialog(const char* path) {
    if (!b.dialog) return;
    free(b.dialog);
    b.dialog = NULL, b.dialog_call = 0;
    nkw_push(&(Said){.kind = SAID_DIALOG, .a = path != NULL, .n = b.token}, path, path ? strlen(path) : 0);
}
static void on_answer(Iter* i) {
    uint32_t how = 2;
    char* path = NULL;
    if (d.dbus_message_iter_get_arg_type(i) == T_UINT) d.dbus_message_iter_get_basic(i, &how);
    d.dbus_message_iter_next(i);
    if (how == 0 && d.dbus_message_iter_get_arg_type(i) == T_ARRAY) {
        Iter all, entry, value, uris;
        for (d.dbus_message_iter_recurse(i, &all); d.dbus_message_iter_get_arg_type(&all) == T_ENTRY; d.dbus_message_iter_next(&all)) {
            d.dbus_message_iter_recurse(&all, &entry);
            if (!next_string(&entry, "uris") || d.dbus_message_iter_get_arg_type(&entry) != T_VARIANT) continue;
            d.dbus_message_iter_recurse(&entry, &value);
            if (d.dbus_message_iter_get_arg_type(&value) != T_ARRAY) continue;
            d.dbus_message_iter_recurse(&value, &uris);
            const char* uri = NULL;
            if (d.dbus_message_iter_get_arg_type(&uris) == T_STRING) d.dbus_message_iter_get_basic(&uris, &uri);
            size_t bytes;
            uint32_t count;
            free(path);
            path = uri ? nkw_paths(uri, strlen(uri), &bytes, &count) : NULL;
            if (path && !count) free(path), path = NULL;
        }
    }
    close_dialog(path);
    free(path);
}
static void on_message(DBusMessage* m) {
    Iter i;
    bool has = d.dbus_message_iter_init(m, &i);
    uint32_t to = d.dbus_message_get_reply_serial(m);
    if (to && to == b.theme_call) {
        b.theme_call = 0;
        bool dark = b.dark;
        if (d.dbus_message_get_type(m) != METHOD_ERROR && has && read_scheme(i, &dark) && dark != b.dark) {
            b.dark = dark;
            nkw_push(&(Said){.kind = SAID_THEME, .a = dark}, NULL, 0);
        }
    } else if (to && to == b.dialog_call) {
        if (d.dbus_message_get_type(m) == METHOD_ERROR) return close_dialog("");
        // Older ones name the object themselves
        const char* path = NULL;
        if (has && d.dbus_message_iter_get_arg_type(&i) == T_PATH) d.dbus_message_iter_get_basic(&i, &path);
        if (path && b.dialog && strcmp(path, b.dialog)) free(b.dialog), b.dialog = strdup(path);
    } else if (d.dbus_message_is_signal(m, REQUEST, "Response")) {
        const char* path = d.dbus_message_get_path(m);
        if (has && path && b.dialog && !strcmp(path, b.dialog)) on_answer(&i);
    } else if (has && d.dbus_message_is_signal(m, SETTINGS, "SettingChanged")) {
        bool ours = next_string(&i, LOOKS);
        ours = next_string(&i, SCHEME) && ours;
        bool dark = b.dark;
        if (ours && read_scheme(i, &dark) && dark != b.dark) {
            b.dark = dark;
            nkw_push(&(Said){.kind = SAID_THEME, .a = dark}, NULL, 0);
        }
    }
}
void nkd_pump(void) {
    if (!b.bus) return;
    d.dbus_connection_read_write(b.bus, 0);
    DBusMessage* m;
    while ((m = d.dbus_connection_pop_message(b.bus))) {
        on_message(m);
        d.dbus_message_unref(m);
    }
    if (d.dbus_connection_get_is_connected(b.bus)) return;
    close_dialog("");
    d.dbus_connection_close(b.bus);
    d.dbus_connection_unref(b.bus);
    b.bus = NULL;
}
int nkd_fd(void) {
    int fd = -1;
    return b.bus && d.dbus_connection_get_unix_fd(b.bus, &fd) ? fd : -1;
}
void nkd_start(void) {
    if (!open_library() || b.bus || !(b.bus = d.dbus_bus_get_private(SESSION, NULL))) return;
    d.dbus_connection_set_exit_on_disconnect(b.bus, 0);
    d.dbus_bus_add_match(b.bus, "type='signal',sender='org.freedesktop.portal.Desktop',interface='org.freedesktop.portal.Settings',member='SettingChanged'", NULL);
    d.dbus_bus_add_match(b.bus, "type='signal',sender='org.freedesktop.portal.Desktop',interface='org.freedesktop.portal.Request',member='Response'", NULL);
    DBusMessage* m = d.dbus_message_new_method_call(PORTAL, DESKTOP, SETTINGS, "Read");
    if (!m) return;
    Iter i;
    d.dbus_message_iter_init_append(m, &i);
    add_string(&i, LOOKS);
    add_string(&i, SCHEME);
    b.theme_call = send(m);
    // A portal that runs answers at once, and the first frame has the right colours. One that has to start tells later
    for (uint64_t until = nkw_now() + 200000000; b.bus && b.theme_call && nkw_now() < until;) {
        struct pollfd p = {nkd_fd(), POLLIN, 0};
        poll(&p, 1, 20);
        nkd_pump();
    }
}
void nkd_stop(void) {
    if (b.bus) {
        d.dbus_connection_close(b.bus);
        d.dbus_connection_unref(b.bus);
    }
    free(b.dialog);
    memset(&b, 0, sizeof b);
}
bool nkd_dark(void) { return b.dark; }

static void add_option(Iter* all, const char* name, int type, const char* kind, const void* value) {
    Iter entry, v;
    d.dbus_message_iter_open_container(all, T_ENTRY, NULL, &entry);
    add_string(&entry, name);
    d.dbus_message_iter_open_container(&entry, T_VARIANT, kind, &v);
    if (type == T_ARRAY) {
        // A path, in bytes with a NUL at the end
        Iter bytes;
        d.dbus_message_iter_open_container(&v, T_ARRAY, "y", &bytes);
        const char* c = value;
        do d.dbus_message_iter_append_basic(&bytes, T_BYTE, c); while (*c++);
        d.dbus_message_iter_close_container(&v, &bytes);
    } else d.dbus_message_iter_append_basic(&v, type, value);
    d.dbus_message_iter_close_container(&entry, &v);
    d.dbus_message_iter_close_container(all, &entry);
}
bool nkd_ask(unsigned long window, bool save, const char* title, const char* dir, const char* name, uint64_t token) {
    if (!b.bus || b.dialog) return false;
    DBusMessage* m = d.dbus_message_new_method_call(PORTAL, DESKTOP, "org.freedesktop.portal.FileChooser", save ? "SaveFile" : "OpenFile");
    if (!m) return false;
    char parent[32], handle[48], path[256], sender[128];
    snprintf(parent, sizeof parent, "x11:%lx", window);
    snprintf(handle, sizeof handle, "napkin%d_%llu", (int)getpid(), (unsigned long long)token);
    snprintf(sender, sizeof sender, "%s", d.dbus_bus_get_unique_name(b.bus) + 1);
    for (char* c = sender; *c; c++) if (*c == '.') *c = '_';
    snprintf(path, sizeof path, "%s/request/%s/%s", DESKTOP, sender, handle);
    Iter i, all;
    const char *its_handle = handle;
    uint32_t yes = 1;
    d.dbus_message_iter_init_append(m, &i);
    add_string(&i, parent);
    add_string(&i, title);
    d.dbus_message_iter_open_container(&i, T_ARRAY, "{sv}", &all);
    add_option(&all, "handle_token", T_STRING, "s", &its_handle);
    if (!save) add_option(&all, "directory", T_BOOL, "b", &yes);
    if (*dir) add_option(&all, "current_folder", T_ARRAY, "ay", dir);
    if (save && *name) add_option(&all, "current_name", T_STRING, "s", &name);
    d.dbus_message_iter_close_container(&i, &all);
    b.dialog = strdup(path);
    b.token = token;
    b.dialog_call = send(m);
    return b.dialog != NULL;
}
#else
typedef int nothing_here;
#endif
