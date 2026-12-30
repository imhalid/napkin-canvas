// Metal's calls of `metal.blood`, made with Vulkan 1.3. Objects are counted: what a command buffer uses lives until the
// graphics card is done with it. Between command buffers every texture is ready to be read by shaders, those of the window
// to be drawn into, so that nobody has to know who used one last.
#ifdef __linux__
#include "linux.h"
#include "vk.h"
#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>

#define INSTANCE_CALLS(X) \
    X(vkCreateDevice) X(vkDestroySurfaceKHR) X(vkEnumerateDeviceExtensionProperties) X(vkEnumeratePhysicalDevices) X(vkGetDeviceProcAddr) \
    X(vkGetPhysicalDeviceFeatures2) X(vkGetPhysicalDeviceMemoryProperties) X(vkGetPhysicalDeviceProperties) \
    X(vkGetPhysicalDeviceQueueFamilyProperties)
#define WINDOW_CALLS(X) \
    X(vkCreateXlibSurfaceKHR) X(vkGetPhysicalDeviceSurfaceCapabilitiesKHR) X(vkGetPhysicalDeviceSurfaceFormatsKHR) \
    X(vkGetPhysicalDeviceSurfaceSupportKHR)
#define DEVICE_CALLS(X) \
    X(vkAllocateCommandBuffers) X(vkAllocateMemory) X(vkBeginCommandBuffer) X(vkBindBufferMemory) X(vkBindImageMemory) X(vkCmdBeginRendering) \
    X(vkCmdBindPipeline) X(vkCmdBlitImage) X(vkCmdClearColorImage) X(vkCmdCopyBufferToImage) X(vkCmdCopyImage) X(vkCmdCopyImageToBuffer) \
    X(vkCmdDraw) X(vkCmdEndRendering) X(vkCmdPipelineBarrier2) X(vkCmdPushConstants) X(vkCmdPushDescriptorSetKHR) X(vkCmdResetQueryPool) \
    X(vkCmdSetScissor) X(vkCmdSetViewport) X(vkCmdWriteTimestamp2) X(vkCreateBuffer) X(vkCreateCommandPool) X(vkCreateDescriptorSetLayout) \
    X(vkCreateFence) X(vkCreateGraphicsPipelines) X(vkCreateImage) X(vkCreateImageView) X(vkCreatePipelineLayout) X(vkCreateQueryPool) \
    X(vkCreateSampler) X(vkCreateSemaphore) X(vkCreateShaderModule) X(vkDestroyBuffer) X(vkDestroyCommandPool) \
    X(vkDestroyDescriptorSetLayout) X(vkDestroyDevice) X(vkDestroyFence) X(vkDestroyImage) X(vkDestroyImageView) X(vkDestroyPipeline) \
    X(vkDestroyPipelineLayout) X(vkDestroyQueryPool) X(vkDestroySampler) X(vkDestroySemaphore) X(vkDestroyShaderModule) X(vkDeviceWaitIdle) \
    X(vkEndCommandBuffer) X(vkFreeMemory) X(vkGetBufferMemoryRequirements) X(vkGetDeviceQueue) X(vkGetFenceStatus) \
    X(vkGetImageMemoryRequirements) X(vkGetQueryPoolResults) X(vkMapMemory) X(vkQueueSubmit) X(vkResetCommandPool) X(vkResetFences) \
    X(vkWaitForFences)
#define SWAPCHAIN_CALLS(X) X(vkAcquireNextImageKHR) X(vkCreateSwapchainKHR) X(vkDestroySwapchainKHR) X(vkGetSwapchainImagesKHR) X(vkQueuePresentKHR)

#define FIELD(name) PFN_##name name;
enum { K_DEVICE = 0x4e4b0001, K_QUEUE, K_LIBRARY, K_PIPELINE, K_BUFFER, K_TEXTURE, K_COMMANDS, K_PASS };
enum { RECORDING, SENT, DONE, FAILED };
enum { SLOTS = 5, IMAGES = 3, SMALL_BYTES = 16 + 64 };
#define CHUNK_BYTES ((uint64_t)4 << 20)
// Uploads that may wait for the next commit
#define MOST_WAITING ((uint64_t)64 << 20)
#define SPARE_CHUNKS 8

typedef struct Device Device;
typedef struct {
    uint32_t kind;
    _Atomic uint32_t refs;
    Device* dev;
} Obj;
typedef struct Chunk {
    struct Chunk* next;
    VkBuffer buffer;
    VkDeviceMemory memory;
    uint8_t* at;
    uint64_t size, used;
} Chunk;
typedef struct {
    Obj o;
    uint32_t format, w, h, levels;
    bool target, of_window;
    VkImage image;
    VkImageView view;   // all levels
    VkImageView top;    // the first, to draw into
    VkDeviceMemory memory;
    uint64_t bytes;
    uint8_t* plain;     // its pixels, without Vulkan
    // The last commands that hold it, so that they do so once
    _Atomic uint64_t held_by;
} Texture;
typedef struct {
    Obj o;
    VkBuffer buffer;
    VkDeviceMemory memory;
    uint8_t* at;
    uint64_t size, bytes;
} Buffer;
typedef struct {
    Obj o;
    uint64_t n;
    uint32_t* words;
} Library;
typedef struct {
    Obj o;
    VkPipeline pipeline;
} Pipeline;
typedef struct Commands Commands;
typedef struct {
    Obj o;
    Commands* commands;
    Texture* target;
    Buffer* buffers[SLOTS];
    uint64_t at[SLOTS];
    Texture* images[IMAGES];
    uint32_t changed; // bits of the slots, then of the images, then of the samplers
} Pass;
struct Commands {
    Obj o;
    Commands* next;
    VkCommandPool pool;
    VkCommandBuffer cb;
    VkFence fence;
    VkQueryPool times;
    uint64_t id;
    _Atomic int state;
    Obj** held;
    uint32_t held_n, held_most;
    Chunk* chunks;
    uint64_t waiting; // bytes in the chunks
    Pass pass;
};
typedef struct {
    Texture* texture;
    VkSemaphore shown;
} Frame;
struct Device {
    Obj o;
    // Devices and queues that callers hold
    _Atomic uint32_t handles;
    bool plain;
    _Atomic bool lost;
    VkPhysicalDevice phys;
    VkDevice d;
    VkQueue queue;
    uint32_t family;
    VkPhysicalDeviceProperties props;
    VkPhysicalDeviceMemoryProperties mem;
    bool times, shows;
    VkSampler samplers[4];
    VkDescriptorSetLayout set;
    VkPipelineLayout layout;
    _Atomic uint64_t bytes;
    _Atomic uint64_t ids;
    // Guards the queue and everything below
    pthread_mutex_t lock;
    Commands* uploads;
    Commands* under_way; // given back before the graphics card was done
    Commands* spare;
    Chunk* chunks;
    uint32_t chunk_n;
#define X FIELD
    DEVICE_CALLS(X) SWAPCHAIN_CALLS(X)
#undef X
};

static pthread_mutex_t shared_lock = PTHREAD_MUTEX_INITIALIZER;
static Device* shared;
static VkPhysicalDevice passed[MOST_CARDS];
static uint32_t passed_n;
static struct {
    bool tried, windows;
    VkInstance it;
    PFN_vkGetInstanceProcAddr get;
#define X FIELD
    INSTANCE_CALLS(X) WINDOW_CALLS(X)
#undef X
} vk;

static void* as(uint64_t n, uint32_t kind) {
    Obj* o = (Obj*)(uintptr_t)n;
    return o && o->kind == kind ? o : NULL;
}
static uint64_t number(void* o) { return (uint64_t)(uintptr_t)o; }
static void* new_object(size_t size, uint32_t kind, Device* dev) {
    Obj* o = calloc(1, size);
    if (!o) return NULL;
    o->kind = kind;
    o->dev = dev;
    atomic_store(&o->refs, 1);
    if (dev) atomic_fetch_add(&dev->o.refs, 1);
    return o;
}
static void let_go(Obj* o);
void nkv_wait(uint64_t commands);
uint32_t nkv_state(uint64_t commands);
static bool fine(Device* d, VkResult r) {
    if (r == VK_ERROR_DEVICE_LOST) atomic_store(&d->lost, true);
    return r == VK_SUCCESS;
}

// ---- Memory

static uint32_t memory_type(Device* d, uint32_t allowed, VkMemoryPropertyFlags wanted) {
    for (uint32_t i = 0; i < d->mem.memoryTypeCount; i++)
        if (allowed & 1u << i && (d->mem.memoryTypes[i].propertyFlags & wanted) == wanted) return i;
    return UINT32_MAX;
}
static VkDeviceMemory take_memory(Device* d, VkMemoryRequirements need, VkMemoryPropertyFlags wanted, VkMemoryPropertyFlags or_else) {
    uint32_t type = memory_type(d, need.memoryTypeBits, wanted);
    if (type == UINT32_MAX) type = memory_type(d, need.memoryTypeBits, or_else);
    if (type == UINT32_MAX) return VK_NULL_HANDLE;
    VkMemoryAllocateInfo info = {.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .allocationSize = need.size, .memoryTypeIndex = type};
    VkDeviceMemory out = VK_NULL_HANDLE;
    if (!fine(d, d->vkAllocateMemory(d->d, &info, NULL, &out))) return VK_NULL_HANDLE;
    atomic_fetch_add(&d->bytes, need.size);
    return out;
}
// Memory of the CPU that the graphics card reads and writes too.
static bool mapped(Device* d, uint64_t size, VkBufferUsageFlags usage, bool read_back, VkBuffer* buffer, VkDeviceMemory* memory, uint8_t** at, uint64_t* bytes) {
    VkBufferCreateInfo info = {.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = size, .usage = usage};
    *buffer = VK_NULL_HANDLE, *memory = VK_NULL_HANDLE;
    if (!fine(d, d->vkCreateBuffer(d->d, &info, NULL, buffer))) return false;
    VkMemoryRequirements need;
    d->vkGetBufferMemoryRequirements(d->d, *buffer, &need);
    VkMemoryPropertyFlags shared_by_both = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
    *memory = take_memory(d, need, shared_by_both | (read_back ? VK_MEMORY_PROPERTY_HOST_CACHED_BIT : 0), shared_by_both);
    void* start = NULL;
    if (*memory && fine(d, d->vkBindBufferMemory(d->d, *buffer, *memory, 0)) && fine(d, d->vkMapMemory(d->d, *memory, 0, VK_WHOLE_SIZE, 0, &start))) {
        *at = start;
        *bytes = need.size;
        return true;
    }
    d->vkDestroyBuffer(d->d, *buffer, NULL);
    if (*memory) {
        d->vkFreeMemory(d->d, *memory, NULL);
        atomic_fetch_sub(&d->bytes, need.size);
    }
    return false;
}
static void free_chunk(Device* d, Chunk* c) {
    d->vkDestroyBuffer(d->d, c->buffer, NULL);
    d->vkFreeMemory(d->d, c->memory, NULL);
    atomic_fetch_sub(&d->bytes, c->size);
    free(c);
}

// ---- Commands

static bool hold(Commands* c, Obj* o) {
    if (c->held_n == c->held_most) {
        if (c->held_most > UINT32_MAX / 2) return false;
        uint32_t most = c->held_most ? c->held_most * 2 : 64;
        Obj** more = realloc(c->held, most * sizeof *more);
        if (!more) return false;
        c->held = more, c->held_most = most;
    }
    atomic_fetch_add(&o->refs, 1);
    c->held[c->held_n++] = o;
    return true;
}
static bool hold_texture(Commands* c, Texture* t) {
    if (atomic_load(&t->held_by) == c->id) return true;
    if (!hold(c, &t->o)) return false;
    atomic_store(&t->held_by, c->id);
    return true;
}

static void barrier(Commands* c, VkImage image, uint32_t level, uint32_t levels, VkImageLayout from, VkImageLayout to) {
    // Few enough in a frame that naming the stages would gain nothing
    VkImageMemoryBarrier2 b = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER_2,
        .srcStageMask = VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT,
        .srcAccessMask = VK_ACCESS_2_MEMORY_WRITE_BIT,
        .dstStageMask = VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT,
        .dstAccessMask = VK_ACCESS_2_MEMORY_READ_BIT | VK_ACCESS_2_MEMORY_WRITE_BIT,
        .oldLayout = from,
        .newLayout = to,
        .srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED,
        .dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED,
        .image = image,
        .subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, level, levels, 0, 1},
    };
    VkDependencyInfo info = {.sType = VK_STRUCTURE_TYPE_DEPENDENCY_INFO, .imageMemoryBarrierCount = 1, .pImageMemoryBarriers = &b};
    c->o.dev->vkCmdPipelineBarrier2(c->cb, &info);
}
static VkImageLayout at_rest(const Texture* t) {
    return t->of_window ? VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL : VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
}
static void leave_rest(Commands* c, Texture* t, VkImageLayout to) { barrier(c, t->image, 0, t->levels, at_rest(t), to); }
static void to_rest(Commands* c, Texture* t, VkImageLayout from) { barrier(c, t->image, 0, t->levels, from, at_rest(t)); }

static void destroy_commands(Device* d, Commands* c) {
    if (c->times) d->vkDestroyQueryPool(d->d, c->times, NULL);
    if (c->fence) d->vkDestroyFence(d->d, c->fence, NULL);
    if (c->pool) d->vkDestroyCommandPool(d->d, c->pool, NULL);
    free(c->held);
    free(c);
}
// Lets go of what it used. The graphics card is done with it; the lock is held.
static void clean(Device* d, Commands* c) {
    for (Chunk* k = c->chunks; k;) {
        Chunk* next = k->next;
        if (k->size == CHUNK_BYTES && d->chunk_n < SPARE_CHUNKS) {
            k->used = 0, k->next = d->chunks;
            d->chunks = k, d->chunk_n++;
        } else free_chunk(d, k);
        k = next;
    }
    c->chunks = NULL, c->waiting = 0;
}
// What it held, after `clean` and without the lock: ending a texture may end the device.
static Commands* reuse(Device* d, Commands* list) {
    Commands* first = list;
    for (Commands* c = list; c; c = c->next) {
        for (uint32_t i = 0; i < c->held_n; i++) let_go(c->held[i]);
        c->held_n = 0;
    }
    pthread_mutex_lock(&d->lock);
    while (first) {
        Commands* next = first->next;
        if (d->vkResetCommandPool(d->d, first->pool, 0) == VK_SUCCESS && (atomic_load(&first->state) == RECORDING || d->vkResetFences(d->d, 1, &first->fence) == VK_SUCCESS)) {
            first->next = d->spare;
            d->spare = first;
        } else destroy_commands(d, first);
        first = next;
    }
    pthread_mutex_unlock(&d->lock);
    return NULL;
}
// Those given back earlier that are done by now, in a list for `reuse`. The lock is held.
static Commands* finished(Device* d) {
    Commands *done = NULL, **at = &d->under_way;
    while (*at) {
        Commands* c = *at;
        VkResult r = d->vkGetFenceStatus(d->d, c->fence);
        if (r == VK_NOT_READY) {
            at = &c->next;
            continue;
        }
        fine(d, r);
        *at = c->next;
        clean(d, c);
        c->next = done;
        done = c;
    }
    return done;
}

// Counts for nobody: the caller does. The lock is held.
static Commands* start_commands(Device* d) {
    Commands* c = d->spare;
    if (c) d->spare = c->next;
    else {
        c = calloc(1, sizeof *c);
        if (!c) return NULL;
        VkCommandPoolCreateInfo pool = {.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, .flags = VK_COMMAND_POOL_CREATE_TRANSIENT_BIT, .queueFamilyIndex = d->family};
        VkFenceCreateInfo fence = {.sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
        VkQueryPoolCreateInfo times = {.sType = VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO, .queryType = VK_QUERY_TYPE_TIMESTAMP, .queryCount = 2};
        bool ok = fine(d, d->vkCreateCommandPool(d->d, &pool, NULL, &c->pool)) && fine(d, d->vkCreateFence(d->d, &fence, NULL, &c->fence));
        if (ok && d->times) ok = fine(d, d->vkCreateQueryPool(d->d, &times, NULL, &c->times));
        if (ok) {
            VkCommandBufferAllocateInfo one = {
                .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, .commandPool = c->pool, .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = 1};
            ok = fine(d, d->vkAllocateCommandBuffers(d->d, &one, &c->cb));
        }
        if (!ok) {
            destroy_commands(d, c);
            return NULL;
        }
    }
    c->o.kind = K_COMMANDS, c->o.dev = d, c->next = NULL;
    c->id = atomic_fetch_add(&d->ids, 1) + 1;
    atomic_store(&c->o.refs, 1);
    atomic_store(&c->state, RECORDING);
    c->pass.o.kind = 0;
    VkCommandBufferBeginInfo begin = {.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, .flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT};
    if (!fine(d, d->vkBeginCommandBuffer(c->cb, &begin))) {
        destroy_commands(d, c);
        return NULL;
    }
    if (c->times) {
        d->vkCmdResetQueryPool(c->cb, c->times, 0, 2);
        d->vkCmdWriteTimestamp2(c->cb, VK_PIPELINE_STAGE_2_TOP_OF_PIPE_BIT, c->times, 0);
    }
    return c;
}
// The lock is held.
static bool send(Device* d, Commands* c, VkSemaphore after, VkSemaphore then) {
    if (c->times) d->vkCmdWriteTimestamp2(c->cb, VK_PIPELINE_STAGE_2_BOTTOM_OF_PIPE_BIT, c->times, 1);
    VkPipelineStageFlags all = VK_PIPELINE_STAGE_ALL_COMMANDS_BIT;
    VkSubmitInfo info = {
        .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO,
        .waitSemaphoreCount = after ? 1 : 0, .pWaitSemaphores = &after, .pWaitDstStageMask = &all,
        .commandBufferCount = 1, .pCommandBuffers = &c->cb,
        .signalSemaphoreCount = then ? 1 : 0, .pSignalSemaphores = &then,
    };
    bool ok = fine(d, d->vkEndCommandBuffer(c->cb)) && !atomic_load(&d->lost) && fine(d, d->vkQueueSubmit(d->queue, 1, &info, c->fence));
    atomic_store(&c->state, ok ? SENT : FAILED);
    return ok;
}
// Commands nobody asks about any more. Those that never went out are put into `gone`, for `reuse`. The lock is held.
static void retire(Device* d, Commands* c, Commands** gone) {
    if (atomic_load(&c->state) == SENT) {
        c->next = d->under_way;
        d->under_way = c;
        return;
    }
    clean(d, c);
    // Its fence was never given to the queue
    if (atomic_load(&c->state) == FAILED) atomic_store(&c->state, RECORDING);
    c->next = *gone;
    *gone = c;
}
// What the CPU wrote goes ahead of the commands committed next. The lock is held.
static void send_uploads(Device* d, Commands** gone) {
    Commands* c = d->uploads;
    if (!c) return;
    d->uploads = NULL;
    send(d, c, VK_NULL_HANDLE, VK_NULL_HANDLE);
    retire(d, c, gone);
}
static Commands* uploads(Device* d) {
    if (!d->uploads) d->uploads = start_commands(d);
    return d->uploads;
}
// Room to write `bytes` that the uploads copy from. The lock is held.
static uint8_t* staged(Device* d, Commands* c, uint64_t bytes, VkBuffer* buffer, uint64_t* at) {
    Chunk* k = c->chunks;
    uint64_t from = k ? (k->used + 15) / 16 * 16 : 0;
    if (!k || from > k->size || bytes > k->size - from) {
        if (bytes <= CHUNK_BYTES && d->chunks) {
            k = d->chunks;
            d->chunks = k->next, d->chunk_n--;
        } else {
            k = calloc(1, sizeof *k);
            if (!k) return NULL;
            k->size = bytes > CHUNK_BYTES ? bytes : CHUNK_BYTES;
            uint64_t real;
            if (!mapped(d, k->size, VK_BUFFER_USAGE_TRANSFER_SRC_BIT, false, &k->buffer, &k->memory, &k->at, &real)) {
                free(k);
                return NULL;
            }
            // `free_chunk` gives back what was counted
            atomic_fetch_sub(&d->bytes, real - k->size);
        }
        k->next = c->chunks;
        c->chunks = k;
        from = 0;
    }
    k->used = from + bytes;
    c->waiting += bytes;
    *buffer = k->buffer, *at = from;
    return k->at + from;
}

// ---- Devices

static bool open_library(void) {
    // `shared_lock` is held
    if (vk.tried) return vk.it != VK_NULL_HANDLE;
    vk.tried = true;
    void* lib = dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return false;
    vk.get = (PFN_vkGetInstanceProcAddr)dlsym(lib, "vkGetInstanceProcAddr");
    if (!vk.get) return false;
    PFN_vkCreateInstance create = (PFN_vkCreateInstance)vk.get(NULL, "vkCreateInstance");
    PFN_vkEnumerateInstanceVersion version = (PFN_vkEnumerateInstanceVersion)vk.get(NULL, "vkEnumerateInstanceVersion");
    PFN_vkEnumerateInstanceExtensionProperties list = (PFN_vkEnumerateInstanceExtensionProperties)vk.get(NULL, "vkEnumerateInstanceExtensionProperties");
    uint32_t has = 0, n = 0, found = 0;
    if (!create || !version || !list || version(&has) != VK_SUCCESS || has < VK_API_VERSION_1_3) return false;
    if (list(NULL, &n, NULL) == VK_SUCCESS && n) {
        VkExtensionProperties* all = calloc(n, sizeof *all);
        if (all && list(NULL, &n, all) >= 0)
            for (uint32_t i = 0; i < n; i++)
                found += !strcmp(all[i].extensionName, "VK_KHR_surface") || !strcmp(all[i].extensionName, "VK_KHR_xlib_surface");
        free(all);
    }
    const char* names[] = {"VK_KHR_surface", "VK_KHR_xlib_surface"};
    VkApplicationInfo app = {.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .pApplicationName = "napkin", .apiVersion = VK_API_VERSION_1_3};
    VkInstanceCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &app, .enabledExtensionCount = found == 2 ? 2 : 0, .ppEnabledExtensionNames = names};
    VkInstance it = VK_NULL_HANDLE;
    if (create(&info, NULL, &it) != VK_SUCCESS) return false;
    bool whole = true;
#define X(name) whole = (vk.name = (PFN_##name)vk.get(it, #name)) && whole;
    INSTANCE_CALLS(X)
    if (!whole) return false;
    if (found == 2) { WINDOW_CALLS(X) }
#undef X
    vk.windows = found == 2 && whole;
    vk.it = it;
    return true;
}

// Whether everything drawing needs is there; says in `family` which queues draw.
static bool usable(VkPhysicalDevice p, uint32_t* family, bool* shows) {
    VkPhysicalDeviceProperties props;
    vk.vkGetPhysicalDeviceProperties(p, &props);
    if (props.apiVersion < VK_API_VERSION_1_3 || props.limits.maxPushConstantsSize < SMALL_BYTES) return false;
    uint32_t n = 0;
    bool push = false;
    *shows = false;
    if (vk.vkEnumerateDeviceExtensionProperties(p, NULL, &n, NULL) != VK_SUCCESS || !n) return false;
    VkExtensionProperties* all = calloc(n, sizeof *all);
    if (all && vk.vkEnumerateDeviceExtensionProperties(p, NULL, &n, all) >= 0)
        for (uint32_t i = 0; i < n; i++) {
            push |= !strcmp(all[i].extensionName, "VK_KHR_push_descriptor");
            *shows |= !strcmp(all[i].extensionName, "VK_KHR_swapchain");
        }
    free(all);
    VkPhysicalDeviceVulkan13Features v13 = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES};
    VkPhysicalDeviceFeatures2 f = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2, .pNext = &v13};
    vk.vkGetPhysicalDeviceFeatures2(p, &f);
    if (!push || !v13.dynamicRendering || !v13.synchronization2 || !v13.robustImageAccess) return false;
    VkQueueFamilyProperties families[32];
    n = 32;
    vk.vkGetPhysicalDeviceQueueFamilyProperties(p, &n, families);
    for (uint32_t i = 0; i < n; i++)
        if (families[i].queueFlags & VK_QUEUE_GRAPHICS_BIT) {
            *family = i;
            return true;
        }
    return false;
}

static void end_device(Device* d) {
    if (d->d && d->vkDeviceWaitIdle) {
        // What is still there uses no object, or that would have kept the device
        d->vkDeviceWaitIdle(d->d);
        if (d->uploads) d->uploads->next = d->under_way, d->under_way = d->uploads;
        while (d->under_way) {
            Commands* next = d->under_way->next;
            clean(d, d->under_way);
            destroy_commands(d, d->under_way);
            d->under_way = next;
        }
        while (d->spare) {
            Commands* next = d->spare->next;
            destroy_commands(d, d->spare);
            d->spare = next;
        }
        while (d->chunks) {
            Chunk* next = d->chunks->next;
            free_chunk(d, d->chunks);
            d->chunks = next;
        }
        if (d->layout) d->vkDestroyPipelineLayout(d->d, d->layout, NULL);
        if (d->set) d->vkDestroyDescriptorSetLayout(d->d, d->set, NULL);
        for (int i = 0; i < 4; i++) if (d->samplers[i]) d->vkDestroySampler(d->d, d->samplers[i], NULL);
        d->vkDestroyDevice(d->d, NULL);
    }
    pthread_mutex_destroy(&d->lock);
    free(d);
}

static bool set_up(Device* d) {
    float one = 1;
    const char* names[] = {"VK_KHR_push_descriptor", "VK_KHR_swapchain"};
    VkDeviceQueueCreateInfo queue = {.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueFamilyIndex = d->family, .queueCount = 1, .pQueuePriorities = &one};
    VkPhysicalDeviceVulkan13Features v13 = {
        .sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES, .robustImageAccess = 1, .synchronization2 = 1, .dynamicRendering = 1};
    VkDeviceCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, .pNext = &v13, .queueCreateInfoCount = 1, .pQueueCreateInfos = &queue,
        .enabledExtensionCount = d->shows && vk.windows ? 2 : 1, .ppEnabledExtensionNames = names};
    if (vk.vkCreateDevice(d->phys, &info, NULL, &d->d) != VK_SUCCESS) return false;
    bool whole = true;
#define X(name) whole = (d->name = (PFN_##name)vk.vkGetDeviceProcAddr(d->d, #name)) && whole;
    DEVICE_CALLS(X)
    if (!whole) return false;
    if (d->shows && vk.windows) { SWAPCHAIN_CALLS(X) }
#undef X
    d->shows = d->shows && vk.windows && whole;
    d->vkGetDeviceQueue(d->d, d->family, 0, &d->queue);

    VkSamplerAddressMode modes[4] = {
        VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE, VK_SAMPLER_ADDRESS_MODE_REPEAT, VK_SAMPLER_ADDRESS_MODE_MIRRORED_REPEAT, VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_BORDER};
    for (int i = 0; i < 4; i++) {
        VkSamplerCreateInfo s = {
            .sType = VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO, .magFilter = VK_FILTER_LINEAR, .minFilter = VK_FILTER_LINEAR, .mipmapMode = VK_SAMPLER_MIPMAP_MODE_LINEAR,
            .addressModeU = modes[i], .addressModeV = modes[i], .addressModeW = modes[i], .maxLod = VK_LOD_CLAMP_NONE,
            .borderColor = VK_BORDER_COLOR_FLOAT_TRANSPARENT_BLACK};
        if (!fine(d, d->vkCreateSampler(d->d, &s, NULL, &d->samplers[i]))) return false;
    }
    // Buffers at the numbers Metal has them under, 1 to 4; then the textures; then the samplers, which never change
    VkDescriptorSetLayoutBinding b[4 + IMAGES + 1];
    uint32_t n = 0;
    VkShaderStageFlags both = VK_SHADER_STAGE_VERTEX_BIT | VK_SHADER_STAGE_FRAGMENT_BIT;
    for (uint32_t i = 1; i < SLOTS; i++) b[n++] = (VkDescriptorSetLayoutBinding){i, VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, 1, both, NULL};
    for (uint32_t i = 0; i < IMAGES; i++) b[n++] = (VkDescriptorSetLayoutBinding){SLOTS + i, VK_DESCRIPTOR_TYPE_SAMPLED_IMAGE, 1, VK_SHADER_STAGE_FRAGMENT_BIT, NULL};
    b[n++] = (VkDescriptorSetLayoutBinding){SLOTS + IMAGES, VK_DESCRIPTOR_TYPE_SAMPLER, 4, VK_SHADER_STAGE_FRAGMENT_BIT, d->samplers};
    VkDescriptorSetLayoutCreateInfo set = {
        .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, .flags = VK_DESCRIPTOR_SET_LAYOUT_CREATE_PUSH_DESCRIPTOR_BIT_KHR, .bindingCount = n, .pBindings = b};
    if (!fine(d, d->vkCreateDescriptorSetLayout(d->d, &set, NULL, &d->set))) return false;
    VkPushConstantRange small = {both, 0, SMALL_BYTES};
    VkPipelineLayoutCreateInfo layout = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .setLayoutCount = 1, .pSetLayouts = &d->set, .pushConstantRangeCount = 1, .pPushConstantRanges = &small};
    return fine(d, d->vkCreatePipelineLayout(d->d, &layout, NULL, &d->layout));
}

static bool is_passed_over(VkPhysicalDevice p) {
    for (uint32_t i = 0; i < passed_n; i++) if (passed[i] == p) return true;
    return false;
}
// The card is not taken again, and what is on it counts as lost.
void nkv_pass_over(uint64_t device) {
    Device* d = as(device, K_DEVICE);
    if (!d || d->plain) return;
    pthread_mutex_lock(&shared_lock);
    if (!is_passed_over(d->phys) && passed_n < MOST_CARDS) passed[passed_n++] = d->phys;
    atomic_store(&d->lost, true);
    pthread_mutex_unlock(&shared_lock);
}
// All that ask share one device while it works, as Metal has it. The first in the driver's order that can draw: that order
// follows what the person set up. One that only plays a graphics card comes last.
uint64_t nkv_new_device(void) {
    pthread_mutex_lock(&shared_lock);
    Device* d = NULL;
    if (shared && !atomic_load(&shared->lost)) {
        d = shared;
        atomic_fetch_add(&d->o.refs, 1);
        atomic_fetch_add(&d->handles, 1);
    } else if (open_library()) {
        VkPhysicalDevice all[MOST_CARDS];
        uint32_t n = MOST_CARDS, family;
        bool shows;
        if (vk.vkEnumeratePhysicalDevices(vk.it, &n, all) < 0) n = 0;
        for (int played = 0; played < 2 && !d; played++)
            for (uint32_t i = 0; i < n && !d; i++) {
                VkPhysicalDeviceProperties props;
                vk.vkGetPhysicalDeviceProperties(all[i], &props);
                if ((props.deviceType == VK_PHYSICAL_DEVICE_TYPE_CPU) != played || is_passed_over(all[i]) || !usable(all[i], &family, &shows)) continue;
                d = new_object(sizeof *d, K_DEVICE, NULL);
                if (!d) break;
                pthread_mutex_init(&d->lock, NULL);
                d->phys = all[i], d->family = family, d->shows = shows, d->props = props;
                vk.vkGetPhysicalDeviceMemoryProperties(d->phys, &d->mem);
                VkQueueFamilyProperties families[32];
                uint32_t k = 32;
                vk.vkGetPhysicalDeviceQueueFamilyProperties(d->phys, &k, families);
                d->times = families[family].timestampValidBits > 0 && props.limits.timestampPeriod > 0;
                atomic_store(&d->handles, 1);
                if (!set_up(d)) {
                    end_device(d);
                    d = NULL;
                }
            }
        // The one before, if there was one, lives on for as long as something of it does
        if (d) shared = d;
    }
    pthread_mutex_unlock(&shared_lock);
    return number(d);
}
uint64_t nkv_new_plain_device(void) {
    Device* d = new_object(sizeof *d, K_DEVICE, NULL);
    if (!d) return 0;
    pthread_mutex_init(&d->lock, NULL);
    d->plain = true;
    d->props.limits.maxImageDimension2D = 16384;
    atomic_store(&d->handles, 1);
    return number(d);
}
// Of a device, or of the one that something was made on.
bool nkv_is_lost(uint64_t object) {
    Obj* o = (Obj*)(uintptr_t)object;
    Device* d = !o ? NULL : o->kind == K_DEVICE ? (Device*)o : o->dev;
    return d && atomic_load(&d->lost);
}
// For tests: as if the graphics card had gone.
void nkv_lose(uint64_t device) {
    Device* d = as(device, K_DEVICE);
    if (d) atomic_store(&d->lost, true);
}
uint64_t nkv_new_queue(uint64_t device) {
    Device* d = as(device, K_DEVICE);
    if (!d) return 0;
    Obj* q = new_object(sizeof *q, K_QUEUE, d);
    if (q) atomic_fetch_add(&d->handles, 1);
    return number(q);
}
uint32_t nkv_max_size(uint64_t device) {
    Device* d = as(device, K_DEVICE);
    if (!d) return 0;
    uint32_t most = d->props.limits.maxImageDimension2D;
    return most < 16384 ? most : 16384;
}
uint64_t nkv_memory(uint64_t device) {
    Device* d = as(device, K_DEVICE);
    return d ? atomic_load(&d->bytes) : 0;
}

// Nobody holds the device by name: nothing will be committed, so what waits for that goes now.
static void end_handle(Device* d) {
    if (atomic_fetch_sub(&d->handles, 1) != 1 || d->plain) return;
    Commands* gone = NULL;
    pthread_mutex_lock(&d->lock);
    send_uploads(d, &gone);
    d->vkDeviceWaitIdle(d->d);
    Commands* done = finished(d);
    // A lost device never finishes them
    while (d->under_way) {
        Commands* c = d->under_way;
        d->under_way = c->next;
        clean(d, c);
        c->next = done, done = c;
    }
    pthread_mutex_unlock(&d->lock);
    reuse(d, gone);
    reuse(d, done);
}

static void end_texture(Texture* t) {
    Device* d = t->o.dev;
    free(t->plain);
    if (d->plain) return;
    if (t->top) d->vkDestroyImageView(d->d, t->top, NULL);
    if (t->view) d->vkDestroyImageView(d->d, t->view, NULL);
    if (t->of_window) return;
    if (t->image) d->vkDestroyImage(d->d, t->image, NULL);
    if (t->memory) {
        d->vkFreeMemory(d->d, t->memory, NULL);
        atomic_fetch_sub(&d->bytes, t->bytes);
    }
}
static void let_go(Obj* o) {
    if (o->kind == K_DEVICE) {
        // `nkv_new_device` may be taking it at this moment
        pthread_mutex_lock(&shared_lock);
        if (atomic_fetch_sub(&o->refs, 1) == 1) {
            if (shared == (Device*)o) shared = NULL;
            end_device((Device*)o);
        }
        pthread_mutex_unlock(&shared_lock);
        return;
    }
    if (atomic_fetch_sub(&o->refs, 1) != 1) return;
    Device* d = o->dev;
    switch (o->kind) {
    case K_COMMANDS: {
        Commands *c = (Commands*)o, *gone = NULL;
        if (d->plain) {
            free(c);
            let_go(&d->o);
            return;
        }
        // With nobody to commit more, nobody would come back for them
        if (!atomic_load(&d->handles)) {
            nkv_wait(number(c));
            nkv_state(number(c));
        }
        o->kind = 0;
        pthread_mutex_lock(&d->lock);
        if (atomic_load(&c->state) == DONE) {
            clean(d, c);
            c->next = NULL;
            gone = c;
        } else retire(d, c, &gone);
        pthread_mutex_unlock(&d->lock);
        reuse(d, gone);
        let_go(&d->o);
        return;
    }
    case K_TEXTURE: end_texture((Texture*)o); break;
    case K_BUFFER: {
        Buffer* b = (Buffer*)o;
        d->vkDestroyBuffer(d->d, b->buffer, NULL);
        d->vkFreeMemory(d->d, b->memory, NULL);
        atomic_fetch_sub(&d->bytes, b->bytes);
        break;
    }
    case K_PIPELINE: d->vkDestroyPipeline(d->d, ((Pipeline*)o)->pipeline, NULL); break;
    case K_LIBRARY: free(((Library*)o)->words); break;
    default: break;
    }
    o->kind = 0;
    free(o);
    let_go(&d->o);
}
void nkv_free(uint64_t object) {
    Obj* o = (Obj*)(uintptr_t)object;
    if (!o) return;
    if (o->kind == K_DEVICE) end_handle((Device*)o);
    if (o->kind == K_QUEUE) end_handle(o->dev);
    let_go(o);
}

// ---- Programs

// `words` has programs one after another: the bytes of a name, the name in whole words, how many words follow, those.
uint64_t nkv_new_library(uint64_t device, const uint32_t* words, uint64_t n) {
    Device* d = as(device, K_DEVICE);
    if (!d || d->plain || !n) return 0;
    Library* l = new_object(sizeof *l, K_LIBRARY, d);
    if (!l) return 0;
    l->words = malloc(n * 4);
    if (!l->words) {
        let_go(&l->o);
        return 0;
    }
    memcpy(l->words, words, n * 4);
    l->n = n;
    return number(l);
}
static VkShaderModule module_of(Library* l, const uint8_t* name, uint64_t len) {
    Device* d = l->o.dev;
    for (uint64_t at = 0; at < l->n;) {
        uint64_t bytes = l->words[at], name_words = (bytes + 3) / 4;
        if (at + 2 + name_words > l->n) break;
        const uint32_t* its_name = l->words + at + 1;
        uint64_t count = l->words[at + 1 + name_words];
        at += 2 + name_words;
        if (count > l->n - at) break;
        if (bytes == len && !memcmp(its_name, name, len)) {
            VkShaderModuleCreateInfo info = {.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO, .codeSize = count * 4, .pCode = l->words + at};
            VkShaderModule m = VK_NULL_HANDLE;
            return fine(d, d->vkCreateShaderModule(d->d, &info, NULL, &m)) ? m : VK_NULL_HANDLE;
        }
        at += count;
    }
    return VK_NULL_HANDLE;
}
static VkFormat vk_format(uint32_t format) {
    return format == PX_COVERAGE ? VK_FORMAT_R8_UNORM : format == PX_SUMS ? VK_FORMAT_R16_SFLOAT : VK_FORMAT_B8G8R8A8_UNORM;
}
static uint32_t pixel_bytes(uint32_t format) { return format == PX_COVERAGE ? 1 : format == PX_SUMS ? 2 : 4; }

uint64_t nkv_new_pipeline(uint64_t library, const uint8_t* vertex, uint64_t vertex_len, const uint8_t* fragment, uint64_t fragment_len, uint32_t format, uint32_t blend) {
    Library* l = as(library, K_LIBRARY);
    if (!l) return 0;
    Device* d = l->o.dev;
    VkShaderModule corner = module_of(l, vertex, vertex_len), pixel = module_of(l, fragment, fragment_len);
    VkPipeline made = VK_NULL_HANDLE;
    if (corner && pixel) {
        VkPipelineShaderStageCreateInfo stages[2] = {
            {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_VERTEX_BIT, .module = corner, .pName = "main"},
            {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_FRAGMENT_BIT, .module = pixel, .pName = "main"},
        };
        VkPipelineVertexInputStateCreateInfo input = {.sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO};
        VkPipelineInputAssemblyStateCreateInfo strip = {.sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO, .topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_STRIP};
        VkPipelineViewportStateCreateInfo view = {.sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO, .viewportCount = 1, .scissorCount = 1};
        VkPipelineRasterizationStateCreateInfo raster = {
            .sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO, .polygonMode = VK_POLYGON_MODE_FILL, .cullMode = VK_CULL_MODE_NONE, .lineWidth = 1};
        VkPipelineMultisampleStateCreateInfo samples = {.sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO, .rasterizationSamples = VK_SAMPLE_COUNT_1_BIT};
        VkBlendOp op = blend == DRAW_MAX ? VK_BLEND_OP_MAX : VK_BLEND_OP_ADD;
        VkBlendFactor ground = blend == DRAW_OVER ? VK_BLEND_FACTOR_ONE_MINUS_SRC_ALPHA : VK_BLEND_FACTOR_ONE;
        VkPipelineColorBlendAttachmentState how = {
            .blendEnable = blend != DRAW_REPLACE, .srcColorBlendFactor = VK_BLEND_FACTOR_ONE, .dstColorBlendFactor = ground, .colorBlendOp = op,
            .srcAlphaBlendFactor = VK_BLEND_FACTOR_ONE, .dstAlphaBlendFactor = ground, .alphaBlendOp = op,
            .colorWriteMask = VK_COLOR_COMPONENT_R_BIT | VK_COLOR_COMPONENT_G_BIT | VK_COLOR_COMPONENT_B_BIT | VK_COLOR_COMPONENT_A_BIT};
        VkPipelineColorBlendStateCreateInfo blending = {.sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO, .attachmentCount = 1, .pAttachments = &how};
        VkDynamicState moving[] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR};
        VkPipelineDynamicStateCreateInfo dynamic = {.sType = VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO, .dynamicStateCount = 2, .pDynamicStates = moving};
        VkFormat into = vk_format(format);
        VkPipelineRenderingCreateInfo target = {.sType = VK_STRUCTURE_TYPE_PIPELINE_RENDERING_CREATE_INFO, .colorAttachmentCount = 1, .pColorAttachmentFormats = &into};
        VkGraphicsPipelineCreateInfo info = {
            .sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO, .pNext = &target, .stageCount = 2, .pStages = stages, .pVertexInputState = &input,
            .pInputAssemblyState = &strip, .pViewportState = &view, .pRasterizationState = &raster, .pMultisampleState = &samples, .pColorBlendState = &blending,
            .pDynamicState = &dynamic, .layout = d->layout};
        if (!fine(d, d->vkCreateGraphicsPipelines(d->d, VK_NULL_HANDLE, 1, &info, NULL, &made))) made = VK_NULL_HANDLE;
    }
    if (corner) d->vkDestroyShaderModule(d->d, corner, NULL);
    if (pixel) d->vkDestroyShaderModule(d->d, pixel, NULL);
    if (!made) return 0;
    Pipeline* p = new_object(sizeof *p, K_PIPELINE, d);
    if (p) p->pipeline = made;
    else d->vkDestroyPipeline(d->d, made, NULL);
    return number(p);
}

// ---- Buffers and textures

uint64_t nkv_new_buffer(uint64_t device, uint64_t bytes) {
    Device* d = as(device, K_DEVICE);
    if (!d || d->plain || !bytes) return 0;
    Buffer* b = calloc(1, sizeof *b);
    if (!b) return 0;
    if (!mapped(d, bytes, VK_BUFFER_USAGE_STORAGE_BUFFER_BIT, false, &b->buffer, &b->memory, &b->at, &b->bytes)) {
        free(b);
        return 0;
    }
    b->size = bytes;
    b->o.kind = K_BUFFER, b->o.dev = d;
    atomic_store(&b->o.refs, 1);
    atomic_fetch_add(&d->o.refs, 1);
    return number(b);
}
void* nkv_room(uint64_t buffer, uint64_t* bytes) {
    Buffer* b = as(buffer, K_BUFFER);
    *bytes = b ? b->size : 0;
    return b ? b->at : NULL;
}

static VkImageView view_of(Device* d, VkImage image, VkFormat format, uint32_t levels) {
    VkImageViewCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO, .image = image, .viewType = VK_IMAGE_VIEW_TYPE_2D, .format = format,
        .subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, levels, 0, 1}};
    VkImageView v = VK_NULL_HANDLE;
    return fine(d, d->vkCreateImageView(d->d, &info, NULL, &v)) ? v : VK_NULL_HANDLE;
}
static bool make_image(Device* d, Texture* t) {
    VkFormat format = vk_format(t->format);
    VkImageCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO, .imageType = VK_IMAGE_TYPE_2D, .format = format, .extent = {t->w, t->h, 1}, .mipLevels = t->levels,
        .arrayLayers = 1, .samples = VK_SAMPLE_COUNT_1_BIT, .tiling = VK_IMAGE_TILING_OPTIMAL,
        .usage = VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT | (t->target ? VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT : 0)};
    if (!fine(d, d->vkCreateImage(d->d, &info, NULL, &t->image))) return false;
    VkMemoryRequirements need;
    d->vkGetImageMemoryRequirements(d->d, t->image, &need);
    t->memory = take_memory(d, need, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0);
    if (!t->memory) return false;
    t->bytes = need.size;
    if (!fine(d, d->vkBindImageMemory(d->d, t->image, t->memory, 0))) return false;
    t->view = view_of(d, t->image, format, t->levels);
    if (t->target) t->top = view_of(d, t->image, format, 1);
    if (!t->view || (t->target && !t->top)) return false;
    pthread_mutex_lock(&d->lock);
    Commands* c = uploads(d);
    bool ok = c && hold_texture(c, t);
    if (ok) {
        // Clear, so that a part nobody wrote never shows what the memory had before
        VkClearColorValue none = {0};
        VkImageSubresourceRange all = {VK_IMAGE_ASPECT_COLOR_BIT, 0, t->levels, 0, 1};
        barrier(c, t->image, 0, t->levels, VK_IMAGE_LAYOUT_UNDEFINED, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL);
        d->vkCmdClearColorImage(c->cb, t->image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, &none, 1, &all);
        to_rest(c, t, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL);
    }
    pthread_mutex_unlock(&d->lock);
    return ok;
}
uint64_t nkv_new_texture(uint64_t device, uint32_t format, uint32_t w, uint32_t h, uint32_t mips, uint32_t target) {
    Device* d = as(device, K_DEVICE);
    uint32_t most = nkv_max_size(device);
    if (!d || format > PX_SUMS || !w || !h || w > most || h > most || atomic_load(&d->lost)) return 0;
    Texture* t = new_object(sizeof *t, K_TEXTURE, d);
    if (!t) return 0;
    t->format = format, t->w = w, t->h = h, t->levels = 1, t->target = target != 0;
    if (mips) for (uint32_t side = w > h ? w : h; side > 1; side /= 2) t->levels++;
    bool ok = d->plain ? (t->plain = calloc((size_t)w * h, pixel_bytes(format))) != NULL : make_image(d, t);
    if (ok) return number(t);
    let_go(&t->o);
    return 0;
}
static uint64_t inside(const Texture* t, uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint64_t len) {
    uint64_t each = pixel_bytes(t->format);
    return !w || !h || (uint64_t)x + w > t->w || (uint64_t)y + h > t->h || len < (uint64_t)w * h * each ? 0 : each;
}

uint32_t nkv_write(uint64_t texture, uint32_t x, uint32_t y, uint32_t w, uint32_t h, const uint8_t* bytes, uint64_t len) {
    Texture* t = as(texture, K_TEXTURE);
    if (!t || t->target || t->of_window) return 0;
    uint64_t each = inside(t, x, y, w, h, len), size = (uint64_t)w * h * each;
    if (!each) return 0;
    Device* d = t->o.dev;
    if (d->plain) {
        for (uint32_t i = 0; i < h; i++) memcpy(t->plain + ((uint64_t)(y + i) * t->w + x) * each, bytes + i * w * each, w * each);
        return 1;
    }
    Commands* gone = NULL;
    uint32_t done = 0;
    pthread_mutex_lock(&d->lock);
    Commands* c = uploads(d);
    VkBuffer from;
    uint64_t at;
    uint8_t* to = c && hold_texture(c, t) ? staged(d, c, size, &from, &at) : NULL;
    if (to) {
        memcpy(to, bytes, size);
        VkBufferImageCopy part = {.bufferOffset = at, .imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1}, .imageOffset = {x, y, 0}, .imageExtent = {w, h, 1}};
        barrier(c, t->image, 0, 1, at_rest(t), VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL);
        d->vkCmdCopyBufferToImage(c->cb, from, t->image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &part);
        barrier(c, t->image, 0, 1, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, at_rest(t));
        done = 1;
        if (c->waiting > MOST_WAITING) send_uploads(d, &gone);
    }
    Commands* old = finished(d);
    pthread_mutex_unlock(&d->lock);
    reuse(d, gone);
    reuse(d, old);
    return done;
}

// ---- Drawing

uint64_t nkv_new_commands(uint64_t queue) {
    Obj* q = as(queue, K_QUEUE);
    if (!q) return 0;
    Device* d = q->dev;
    Commands *c, *old = NULL;
    if (d->plain) {
        c = new_object(sizeof *c, K_COMMANDS, d);
        return number(c);
    }
    if (atomic_load(&d->lost)) return 0;
    pthread_mutex_lock(&d->lock);
    old = finished(d);
    c = start_commands(d);
    if (c) atomic_fetch_add(&d->o.refs, 1);
    pthread_mutex_unlock(&d->lock);
    reuse(d, old);
    return number(c);
}

uint64_t nkv_new_pass(uint64_t commands, uint64_t target, uint32_t clear, double r, double g, double b, double a) {
    Commands* c = as(commands, K_COMMANDS);
    Texture* t = as(target, K_TEXTURE);
    if (!c || !t || t->o.dev != c->o.dev || c->o.dev->plain || c->pass.o.kind || !(t->target || t->of_window) || !t->top) return 0;
    Device* d = c->o.dev;
    if (!hold_texture(c, t)) return 0;
    if (!t->of_window) leave_rest(c, t, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL);
    else barrier(c, t->image, 0, 1, at_rest(t), at_rest(t));
    VkRenderingAttachmentInfo into = {
        .sType = VK_STRUCTURE_TYPE_RENDERING_ATTACHMENT_INFO, .imageView = t->top, .imageLayout = VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
        .loadOp = clear ? VK_ATTACHMENT_LOAD_OP_CLEAR : VK_ATTACHMENT_LOAD_OP_LOAD, .storeOp = VK_ATTACHMENT_STORE_OP_STORE,
        .clearValue.color.float32 = {(float)r, (float)g, (float)b, (float)a}};
    VkRenderingInfo info = {
        .sType = VK_STRUCTURE_TYPE_RENDERING_INFO, .renderArea.extent = {t->w, t->h}, .layerCount = 1, .colorAttachmentCount = 1, .pColorAttachments = &into};
    d->vkCmdBeginRendering(c->cb, &info);
    VkViewport view = {0, 0, (float)t->w, (float)t->h, 0, 1};
    VkRect2D all = {{0, 0}, {t->w, t->h}};
    d->vkCmdSetViewport(c->cb, 0, 1, &view);
    d->vkCmdSetScissor(c->cb, 0, 1, &all);
    // The samplers never change, yet every set has to be told of them
    c->pass = (Pass){.o = {.kind = K_PASS, .dev = d}, .commands = c, .target = t, .changed = 1u << (SLOTS + IMAGES)};
    return number(&c->pass);
}
void nkv_pipeline(uint64_t pass, uint64_t pipeline) {
    Pass* p = as(pass, K_PASS);
    Pipeline* l = as(pipeline, K_PIPELINE);
    if (!p || !l || l->o.dev != p->o.dev) return;
    if (!hold(p->commands, &l->o)) { atomic_store(&p->commands->state, FAILED); return; }
    p->o.dev->vkCmdBindPipeline(p->commands->cb, VK_PIPELINE_BIND_POINT_GRAPHICS, l->pipeline);
}
void nkv_buffer(uint64_t pass, uint64_t buffer, uint64_t at, uint32_t slot) {
    Pass* p = as(pass, K_PASS);
    Buffer* b = as(buffer, K_BUFFER);
    if (!p || !b || b->o.dev != p->o.dev || slot < 1 || slot >= SLOTS || at >= b->size) return;
    if (!hold(p->commands, &b->o)) { atomic_store(&p->commands->state, FAILED); return; }
    p->buffers[slot] = b, p->at[slot] = at;
    p->changed |= 1u << slot;
}
// Slot 0 has the view and slot 5 the dots; they follow each other.
void nkv_small(uint64_t pass, const uint8_t* bytes, uint64_t len, uint32_t slot) {
    Pass* p = as(pass, K_PASS);
    uint32_t at = slot == 0 ? 0 : 16, most = slot == 0 ? 16 : SMALL_BYTES - 16;
    if (!p || (slot != 0 && slot != 5) || len > most) return;
    p->o.dev->vkCmdPushConstants(p->commands->cb, p->o.dev->layout, VK_SHADER_STAGE_VERTEX_BIT | VK_SHADER_STAGE_FRAGMENT_BIT, at, (uint32_t)len / 4 * 4, bytes);
}
void nkv_texture(uint64_t pass, uint64_t texture, uint32_t slot) {
    Pass* p = as(pass, K_PASS);
    Texture* t = as(texture, K_TEXTURE);
    if (!p || !t || slot >= IMAGES || !t->view || t == p->target || t->o.dev != p->o.dev) return;
    if (!hold_texture(p->commands, t)) { atomic_store(&p->commands->state, FAILED); return; }
    p->images[slot] = t;
    p->changed |= 1u << (SLOTS + slot);
}
void nkv_quads(uint64_t pass, uint32_t first, uint32_t count) {
    Pass* p = as(pass, K_PASS);
    if (!p || !count || atomic_load(&p->commands->state) == FAILED) return;
    Device* d = p->o.dev;
    if (p->changed) {
        VkWriteDescriptorSet w[SLOTS + IMAGES + 1];
        VkDescriptorBufferInfo buffers[SLOTS];
        VkDescriptorImageInfo images[IMAGES], samplers[4] = {{.sampler = d->samplers[0]}, {.sampler = d->samplers[1]}, {.sampler = d->samplers[2]}, {.sampler = d->samplers[3]}};
        uint32_t n = 0;
        for (uint32_t i = 1; i < SLOTS; i++)
            if (p->changed & 1u << i) {
                uint64_t left = p->buffers[i]->size - p->at[i], most = d->props.limits.maxStorageBufferRange;
                buffers[i] = (VkDescriptorBufferInfo){p->buffers[i]->buffer, p->at[i], left < most ? left : most};
                w[n++] = (VkWriteDescriptorSet){
                    .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstBinding = i, .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, .pBufferInfo = &buffers[i]};
            }
        for (uint32_t i = 0; i < IMAGES; i++)
            if (p->changed & 1u << (SLOTS + i)) {
                images[i] = (VkDescriptorImageInfo){.imageView = p->images[i]->view, .imageLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL};
                w[n++] = (VkWriteDescriptorSet){
                    .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstBinding = SLOTS + i, .descriptorCount = 1, .descriptorType = VK_DESCRIPTOR_TYPE_SAMPLED_IMAGE, .pImageInfo = &images[i]};
            }
        if (p->changed & 1u << (SLOTS + IMAGES))
            w[n++] = (VkWriteDescriptorSet){
                .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstBinding = SLOTS + IMAGES, .descriptorCount = 4, .descriptorType = VK_DESCRIPTOR_TYPE_SAMPLER, .pImageInfo = samplers};
        d->vkCmdPushDescriptorSetKHR(p->commands->cb, VK_PIPELINE_BIND_POINT_GRAPHICS, d->layout, 0, n, w);
        p->changed = 0;
    }
    d->vkCmdDraw(p->commands->cb, 4, count, 0, first);
}
void nkv_end_pass(uint64_t pass) {
    Pass* p = as(pass, K_PASS);
    if (!p) return;
    p->o.dev->vkCmdEndRendering(p->commands->cb);
    if (!p->target->of_window) to_rest(p->commands, p->target, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL);
    p->o.kind = 0;
}

void nkv_make_mips(uint64_t commands, uint64_t texture) {
    Commands* c = as(commands, K_COMMANDS);
    Texture* t = as(texture, K_TEXTURE);
    if (!c || !t || t->o.dev != c->o.dev || c->o.dev->plain || t->levels < 2) return;
    if (!hold_texture(c, t)) { atomic_store(&c->state, FAILED); return; }
    barrier(c, t->image, 0, 1, at_rest(t), VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
    barrier(c, t->image, 1, t->levels - 1, at_rest(t), VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL);
    int32_t w = (int32_t)t->w, h = (int32_t)t->h;
    for (uint32_t i = 1; i < t->levels; i++) {
        int32_t nw = w > 1 ? w / 2 : 1, nh = h > 1 ? h / 2 : 1;
        VkImageBlit half = {
            .srcSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, i - 1, 0, 1}, .srcOffsets = {{0, 0, 0}, {w, h, 1}},
            .dstSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, i, 0, 1}, .dstOffsets = {{0, 0, 0}, {nw, nh, 1}}};
        c->o.dev->vkCmdBlitImage(c->cb, t->image, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, t->image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &half, VK_FILTER_LINEAR);
        barrier(c, t->image, i, 1, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
        w = nw, h = nh;
    }
    to_rest(c, t, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
}
uint32_t nkv_copy_whole(uint64_t commands, uint64_t from, uint64_t to) {
    Commands* c = as(commands, K_COMMANDS);
    Texture *a = as(from, K_TEXTURE), *b = as(to, K_TEXTURE);
    if (!c || !a || !b || a == b || a->o.dev != c->o.dev || b->o.dev != c->o.dev || a->w != b->w || a->h != b->h || a->format != b->format) return 0;
    if (c->o.dev->plain) {
        if (!a->plain || !b->plain) return 0;
        memcpy(b->plain, a->plain, (size_t)a->w * a->h * pixel_bytes(a->format));
        return 1;
    }
    if (!a->image || !b->image) return 0;
    if (!hold_texture(c, a) || !hold_texture(c, b)) return 0;
    leave_rest(c, a, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
    leave_rest(c, b, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL);
    VkImageCopy all = {.srcSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1}, .dstSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1}, .extent = {a->w, a->h, 1}};
    c->o.dev->vkCmdCopyImage(c->cb, a->image, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, b->image, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &all);
    to_rest(c, a, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
    to_rest(c, b, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL);
    return 1;
}

void nkv_commit(uint64_t commands) {
    Commands* c = as(commands, K_COMMANDS);
    if (!c || atomic_load(&c->state) != RECORDING) return;
    Device* d = c->o.dev;
    if (d->plain) {
        atomic_store(&c->state, DONE);
        return;
    }
    if (c->pass.o.kind) nkv_end_pass(number(&c->pass));
    Commands* gone = NULL;
    pthread_mutex_lock(&d->lock);
    send_uploads(d, &gone);
    send(d, c, VK_NULL_HANDLE, VK_NULL_HANDLE);
    pthread_mutex_unlock(&d->lock);
    reuse(d, gone);
}
// 0 while it works, 1 when it is done, 2 when it failed.
uint32_t nkv_state(uint64_t commands) {
    Commands* c = as(commands, K_COMMANDS);
    if (!c) return 2;
    int s = atomic_load(&c->state);
    if (s == SENT) {
        VkResult r = c->o.dev->vkGetFenceStatus(c->o.dev->d, c->fence);
        if (r == VK_NOT_READY) return 0;
        // The fence stays given to the queue, so `FAILED` would have it used again unreset
        if (!fine(c->o.dev, r)) return 2;
        atomic_store(&c->state, DONE);
        s = DONE;
    }
    return s == DONE ? 1 : s == FAILED ? 2 : 0;
}
void nkv_wait(uint64_t commands) {
    Commands* c = as(commands, K_COMMANDS);
    if (!c || atomic_load(&c->state) != SENT) return;
    fine(c->o.dev, c->o.dev->vkWaitForFences(c->o.dev->d, 1, &c->fence, VK_TRUE, UINT64_MAX));
}
uint64_t nkv_time_ns(uint64_t commands) {
    Commands* c = as(commands, K_COMMANDS);
    if (!c || nkv_state(commands) != 1 || !c->times) return 0;
    uint64_t at[2] = {0, 0};
    Device* d = c->o.dev;
    if (d->vkGetQueryPoolResults(d->d, c->times, 0, 2, sizeof at, at, 8, VK_QUERY_RESULT_64_BIT) != VK_SUCCESS || at[1] < at[0]) return 0;
    return (uint64_t)((double)(at[1] - at[0]) * d->props.limits.timestampPeriod);
}

uint32_t nkv_read(uint64_t texture, uint32_t x, uint32_t y, uint32_t w, uint32_t h, uint8_t* out, uint64_t len) {
    Texture* t = as(texture, K_TEXTURE);
    if (!t || t->of_window) return 0;
    uint64_t each = inside(t, x, y, w, h, len), size = (uint64_t)w * h * each;
    if (!each) return 0;
    Device* d = t->o.dev;
    if (d->plain) {
        for (uint32_t i = 0; i < h; i++) memcpy(out + i * w * each, t->plain + ((uint64_t)(y + i) * t->w + x) * each, w * each);
        return 1;
    }
    Buffer b = {0};
    if (!mapped(d, size, VK_BUFFER_USAGE_TRANSFER_DST_BIT, true, &b.buffer, &b.memory, &b.at, &b.bytes)) return 0;
    uint64_t queue = nkv_new_queue(number(d)), commands = nkv_new_commands(queue);
    Commands* c = as(commands, K_COMMANDS);
    bool ok = false;
    if (c && hold_texture(c, t)) {
        VkBufferImageCopy part = {.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1}, .imageOffset = {x, y, 0}, .imageExtent = {w, h, 1}};
        leave_rest(c, t, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
        d->vkCmdCopyImageToBuffer(c->cb, t->image, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, b.buffer, 1, &part);
        to_rest(c, t, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL);
        VkMemoryBarrier2 for_us = {
            .sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER_2, .srcStageMask = VK_PIPELINE_STAGE_2_ALL_COMMANDS_BIT, .srcAccessMask = VK_ACCESS_2_MEMORY_WRITE_BIT,
            .dstStageMask = VK_PIPELINE_STAGE_2_HOST_BIT, .dstAccessMask = VK_ACCESS_2_HOST_READ_BIT};
        VkDependencyInfo info = {.sType = VK_STRUCTURE_TYPE_DEPENDENCY_INFO, .memoryBarrierCount = 1, .pMemoryBarriers = &for_us};
        d->vkCmdPipelineBarrier2(c->cb, &info);
        nkv_commit(commands);
        nkv_wait(commands);
        ok = nkv_state(commands) == 1;
        if (ok) memcpy(out, b.at, size);
    }
    nkv_free(commands);
    d->vkDestroyBuffer(d->d, b.buffer, NULL);
    d->vkFreeMemory(d->d, b.memory, NULL);
    atomic_fetch_sub(&d->bytes, b.bytes);
    nkv_free(queue);
    return ok;
}
const uint8_t* nkv_pixels(uint64_t texture, uint32_t* w, uint32_t* h) {
    Texture* t = as(texture, K_TEXTURE);
    if (!t || !t->plain) return NULL;
    *w = t->w, *h = t->h;
    return t->plain;
}

// ---- The window's frames. One window, on the main thread.

enum { MOST_FRAMES = 8 };
static struct {
    Device* d; // holds a count
    VkSurfaceKHR surface;
    VkSwapchainKHR chain;
    uint32_t w, h, n;
    Frame frames[MOST_FRAMES];
    // The semaphore each `next` waits on, and the commands that did, which end its use
    VkSemaphore ready[MOST_FRAMES + 1];
    Commands* after[MOST_FRAMES + 1];
    uint32_t turn;
    int32_t taken; // the image to draw into, -1 for none
    bool stale;
} win = {.taken = -1};

static void drop_chain(void) {
    Device* d = win.d;
    if (!d) return;
    // Workers send commands to the same queue
    pthread_mutex_lock(&d->lock);
    d->vkDeviceWaitIdle(d->d);
    pthread_mutex_unlock(&d->lock);
    for (uint32_t i = 0; i <= MOST_FRAMES; i++) {
        if (win.after[i]) let_go(&win.after[i]->o);
        if (win.ready[i]) d->vkDestroySemaphore(d->d, win.ready[i], NULL);
        win.after[i] = NULL, win.ready[i] = VK_NULL_HANDLE;
    }
    for (uint32_t i = 0; i < win.n; i++) {
        Frame* f = &win.frames[i];
        if (f->shown) d->vkDestroySemaphore(d->d, f->shown, NULL);
        if (f->texture) {
            // Commands that somebody still asks about may hold it; its image ends with the chain
            if (f->texture->top) d->vkDestroyImageView(d->d, f->texture->top, NULL);
            f->texture->top = VK_NULL_HANDLE, f->texture->image = VK_NULL_HANDLE;
            let_go(&f->texture->o);
        }
        *f = (Frame){0};
    }
    win.n = 0, win.taken = -1, win.turn = 0;
}
static bool make_chain(uint32_t w, uint32_t h) {
    Device* d = win.d;
    drop_chain();
    win.stale = true;
    VkSurfaceCapabilitiesKHR can;
    VkResult r = vk.vkGetPhysicalDeviceSurfaceCapabilitiesKHR(d->phys, win.surface, &can);
    if (r != VK_SUCCESS) {
        fine(d, r);
        return false;
    }
    if (can.currentExtent.width != UINT32_MAX) w = can.currentExtent.width, h = can.currentExtent.height;
    VkSwapchainKHR old = win.chain, made = VK_NULL_HANDLE;
    if (w && h) {
        uint32_t n = can.minImageCount > 3 ? can.minImageCount : 3;
        if (can.maxImageCount && n > can.maxImageCount) n = can.maxImageCount;
        VkCompositeAlphaFlagBitsKHR alpha = can.supportedCompositeAlpha & VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR ? VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR : VK_COMPOSITE_ALPHA_INHERIT_BIT_KHR;
        VkSwapchainCreateInfoKHR info = {
            .sType = VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR, .surface = win.surface, .minImageCount = n, .imageFormat = VK_FORMAT_B8G8R8A8_UNORM,
            .imageColorSpace = VK_COLOR_SPACE_SRGB_NONLINEAR_KHR, .imageExtent = {w, h}, .imageArrayLayers = 1,
            .imageUsage = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT, .preTransform = can.currentTransform, .compositeAlpha = alpha,
            .presentMode = VK_PRESENT_MODE_FIFO_KHR, .clipped = VK_TRUE, .oldSwapchain = old};
        if (!fine(d, d->vkCreateSwapchainKHR(d->d, &info, NULL, &made))) made = VK_NULL_HANDLE;
    }
    if (old) d->vkDestroySwapchainKHR(d->d, old, NULL);
    win.chain = made;
    if (!made) return false;
    VkImage images[MOST_FRAMES];
    uint32_t n = 0;
    if (!fine(d, d->vkGetSwapchainImagesKHR(d->d, made, &n, NULL)) || n > MOST_FRAMES || !fine(d, d->vkGetSwapchainImagesKHR(d->d, made, &n, images))) return false;
    VkSemaphoreCreateInfo semaphore = {.sType = VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO};
    win.n = n, win.w = w, win.h = h;
    bool ok = true;
    for (uint32_t i = 0; i <= n; i++) ok = fine(d, d->vkCreateSemaphore(d->d, &semaphore, NULL, &win.ready[i])) && ok;
    for (uint32_t i = 0; i < n; i++) {
        Texture* t = new_object(sizeof *t, K_TEXTURE, d);
        if (!t) return false;
        t->format = PX_COLOR, t->w = w, t->h = h, t->levels = 1, t->of_window = true, t->image = images[i];
        t->top = view_of(d, images[i], VK_FORMAT_B8G8R8A8_UNORM, 1);
        win.frames[i].texture = t;
        ok = t->top && fine(d, d->vkCreateSemaphore(d->d, &semaphore, NULL, &win.frames[i].shown)) && ok;
    }
    win.stale = !ok;
    return ok;
}
void nkv_detach(void) {
    if (!win.d) return;
    Device* d = win.d;
    drop_chain();
    if (win.chain) d->vkDestroySwapchainKHR(d->d, win.chain, NULL);
    if (win.surface) vk.vkDestroySurfaceKHR(vk.it, win.surface, NULL);
    memset(&win, 0, sizeof win);
    win.taken = -1;
    let_go(&d->o);
}
bool nkv_attach(uint64_t device, void* display, unsigned long window) {
    Device* d = as(device, K_DEVICE);
    nkv_detach();
    if (!d || d->plain || !d->shows) return false;
    VkXlibSurfaceCreateInfoKHR info = {.sType = VK_STRUCTURE_TYPE_XLIB_SURFACE_CREATE_INFO_KHR, .dpy = display, .window = window};
    if (vk.vkCreateXlibSurfaceKHR(vk.it, &info, NULL, &win.surface) != VK_SUCCESS) return false;
    win.d = d;
    atomic_fetch_add(&d->o.refs, 1);
    VkBool32 can = VK_FALSE;
    VkSurfaceFormatKHR formats[64];
    uint32_t n = 64;
    bool ours = false;
    if (vk.vkGetPhysicalDeviceSurfaceSupportKHR(d->phys, d->family, win.surface, &can) == VK_SUCCESS && can &&
        vk.vkGetPhysicalDeviceSurfaceFormatsKHR(d->phys, win.surface, &n, formats) >= 0)
        for (uint32_t i = 0; i < n; i++) ours |= formats[i].format == VK_FORMAT_B8G8R8A8_UNORM;
    if (!ours) nkv_detach();
    return ours;
}

uint64_t nkv_next(uint64_t device, uint32_t w, uint32_t h, uint32_t* got_w, uint32_t* got_h) {
    Device* d = as(device, K_DEVICE);
    if (!d || d != win.d || atomic_load(&d->lost) || !w || !h) return 0;
    if (win.taken < 0) {
        for (bool again = false;; again = true) {
            if ((!win.chain || win.stale || win.w != w || win.h != h) && !make_chain(w, h)) return 0;
            uint32_t k = win.turn % (win.n + 1), i = 0;
            if (win.after[k]) {
                nkv_wait(number(win.after[k]));
                let_go(&win.after[k]->o);
                win.after[k] = NULL;
            }
            uint64_t tenth_of_a_second = 100000000;
            VkResult r = d->vkAcquireNextImageKHR(d->d, win.chain, tenth_of_a_second, win.ready[k], VK_NULL_HANDLE, &i);
            if (r == VK_ERROR_OUT_OF_DATE_KHR && !again) {
                win.stale = true;
                continue;
            }
            if (r != VK_SUCCESS && r != VK_SUBOPTIMAL_KHR) {
                fine(d, r);
                return 0;
            }
            if (r == VK_SUBOPTIMAL_KHR) win.stale = true;
            pthread_mutex_lock(&d->lock);
            Commands* c = start_commands(d);
            bool ok = false;
            if (c) {
                atomic_fetch_add(&d->o.refs, 1);
                barrier(c, win.frames[i].texture->image, 0, 1, VK_IMAGE_LAYOUT_UNDEFINED, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL);
                ok = send(d, c, win.ready[k], VK_NULL_HANDLE);
            }
            pthread_mutex_unlock(&d->lock);
            win.after[k] = c;
            win.turn++;
            if (!ok) {
                win.stale = true;
                return 0;
            }
            win.taken = (int32_t)i;
            break;
        }
    }
    *got_w = win.w, *got_h = win.h;
    return number(win.frames[win.taken].texture);
}
bool nkv_show(void) {
    Device* d = win.d;
    if (!d || win.taken < 0) return false;
    uint32_t i = (uint32_t)win.taken;
    win.taken = -1;
    VkResult r = VK_ERROR_UNKNOWN;
    pthread_mutex_lock(&d->lock);
    Commands* c = start_commands(d);
    if (c) {
        atomic_fetch_add(&d->o.refs, 1);
        barrier(c, win.frames[i].texture->image, 0, 1, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, VK_IMAGE_LAYOUT_PRESENT_SRC_KHR);
        if (send(d, c, VK_NULL_HANDLE, win.frames[i].shown)) {
            VkPresentInfoKHR info = {
                .sType = VK_STRUCTURE_TYPE_PRESENT_INFO_KHR, .waitSemaphoreCount = 1, .pWaitSemaphores = &win.frames[i].shown, .swapchainCount = 1,
                .pSwapchains = &win.chain, .pImageIndices = &i};
            r = d->vkQueuePresentKHR(d->queue, &info);
        }
    }
    pthread_mutex_unlock(&d->lock);
    if (c) let_go(&c->o);
    if (r == VK_SUCCESS) return true;
    fine(d, r);
    win.stale = true;
    return r == VK_SUBOPTIMAL_KHR;
}
#else
typedef int nothing_here;
#endif
