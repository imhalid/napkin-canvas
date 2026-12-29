#include <assert.h>
#include "../native/vulkan.c"

// Fail the next growth of a command's list of resources, not allocations inside the driver.
static bool refuse;
void* __real_realloc(void*, size_t);
void* __wrap_realloc(void* p, size_t size) {
    if (!refuse) return __real_realloc(p, size);
    refuse = false;
    return NULL;
}

int main(void) {
    uint64_t device = nkv_new_device(), queue = nkv_new_queue(device);
    assert(device && queue);
    refuse = true;
    assert(!nkv_new_texture(device, PX_COLOR, 8, 8, 0, 1) && !refuse);
    uint64_t target = nkv_new_texture(device, PX_COLOR, 8, 8, 0, 1);
    uint64_t buffer = nkv_new_buffer(device, 64);
    assert(target && buffer);
    uint64_t commands = nkv_new_commands(queue);
    uint64_t pass = nkv_new_pass(commands, target, 1, 0, 0, 0, 1);
    assert(pass);
    refuse = true;
    for (int i = 0; i < 128 && refuse; i++) nkv_buffer(pass, buffer, 0, 1);
    nkv_end_pass(pass);
    nkv_commit(commands);
    assert(!refuse && nkv_state(commands) == 2);
    nkv_free(commands);

    commands = nkv_new_commands(queue);
    pass = nkv_new_pass(commands, target, 1, 0, 0, 0, 1);
    assert(pass);
    nkv_end_pass(pass);
    nkv_commit(commands);
    nkv_wait(commands);
    assert(nkv_state(commands) == 1);
    nkv_free(commands);
    nkv_free(buffer);
    nkv_free(target);
    nkv_free(queue);
    nkv_free(device);
}
