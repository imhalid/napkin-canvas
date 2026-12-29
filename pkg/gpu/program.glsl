// The programs of `program.blood` in Vulkan's language, line by line. A change to one of them belongs into the other too;
// then run tools/gen_spirv.py. Buffers have the numbers they have in Metal, textures come after them.
#version 460
#extension GL_EXT_samplerless_texture_functions : require

struct Shape {
    vec4 outer_, inner_, outer_r, inner_r;
    vec4 color;
    vec4 turn;
    vec4 to_paint;
    vec2 paint_at;
    vec2 mask;
    vec4 info;
    vec4 part;
    uint kind;
    uint clip;
    vec2 spare;
};
struct Clip { vec4 rect; uint first; uint count; uint spare_a; uint spare_b; };
struct Hole { vec4 rect, radii, turn; vec2 mask; uint kind; uint spare; };
struct Stop { vec4 color; float at; float spare_a, spare_b, spare_c; };
struct Glyph { vec2 at; uint size; uint from; uint color; uint clip; uint kind; uint spare; };
struct Piece { vec2 a, b; vec4 box; vec2 shift; float half_width; float turns; vec2 next; vec2 spare; };

layout(push_constant) uniform Small {
    vec2 size;
    vec2 origin;
    // Of the dots
    vec4 color;
    mat2 m;
    vec2 t;
    float half_size;
    uint round_;
    uint clip;
} f;
#if defined(shape_corner) || defined(shape_pixel)
layout(std430, binding = 1) readonly buffer Shapes { Shape shapes[]; };
#elif defined(glyph_corner)
layout(std430, binding = 1) readonly buffer Glyphs { Glyph glyphs[]; };
#elif defined(dot_corner)
layout(std430, binding = 1) readonly buffer Points { vec2 points[]; };
#else
layout(std430, binding = 1) readonly buffer Pieces { Piece pieces[]; };
#endif
layout(std430, binding = 2) readonly buffer Clips { Clip clips[]; };
layout(std430, binding = 3) readonly buffer Holes { Hole holes[]; };
layout(std430, binding = 4) readonly buffer Stops { Stop stops[]; };
layout(binding = 5) uniform texture2D image;
layout(binding = 6) uniform texture2D sums;
layout(binding = 7) uniform texture2D colors;
layout(binding = 8) uniform sampler samplers[4];

const uint PAINT = 7, MASKED = 8, EVEN_ODD = 16, HARD = 32, NEAREST = 64, ALPHA_LAST = 128, CENTERS = 1024;
const float PI = 3.14159265358979323846;

float saturate(float v) { return clamp(v, 0.0, 1.0); }
vec2 saturate(vec2 v) { return clamp(v, 0.0, 1.0); }
vec2 corner_of(int v) { return vec2(v & 1, v >> 1); }

// Vulkan's y goes down, as the device's does
vec4 on_screen(vec2 at) { return vec4((at - f.origin) / f.size * 2 - 1, 0, 1); }
// The share of the pixel around `p` inside of `r`.
float in_box(vec2 p, vec4 r) {
    vec2 s = saturate(min(p + 0.5, r.zw) - max(p - 0.5, r.xy));
    return s.x * s.y;
}
float corner_radius(vec2 p, vec2 c, vec4 radii) {
    vec2 side = p.x < c.x ? radii.xw : radii.yz;
    return p.y < c.y ? side.x : side.y;
}
float in_round_box(vec2 p, vec4 r, vec4 radii) {
    vec2 c = (r.xy + r.zw) * 0.5;
    float k = corner_radius(p, c, radii);
    if (k > 0) {
        vec2 q = abs(p - c) - (r.zw - r.xy) * 0.5 + k;
        if (q.x > 0 && q.y > 0) return saturate(0.5 + k - length(q));
    }
    return in_box(p, r);
}
// Without smoothing a pixel counts when its middle is inside: a square of one pixel is one pixel wherever it lies.
bool holds(vec2 p, vec4 r, vec4 radii) {
    if (!(all(greaterThanEqual(p, r.xy)) && all(lessThan(p, r.zw)))) return false;
    vec2 c = (r.xy + r.zw) * 0.5;
    float k = corner_radius(p, c, radii);
    vec2 q = abs(p - c) - (r.zw - r.xy) * 0.5 + k;
    return !(k > 0 && q.x > 0 && q.y > 0) || length(q) <= k;
}
// Into the frame that `turn` turns and moves to the device.
vec2 into(vec2 p, vec4 turn) {
    vec2 d = p - turn.zw;
    return vec2(d.x * turn.x + d.y * turn.y, d.y * turn.x - d.x * turn.y);
}
float wound(float v, uint kind) {
    v = abs(v);
    if ((kind & EVEN_ODD) != 0) {
        v = mod(v, 2);
        v = v > 1 ? 2 - v : v;
    }
    v = min(v, 1.0);
    return (kind & HARD) != 0 ? step(0.5, v) : v;
}
float let_through(uint id, vec2 at) {
    Clip c = clips[id];
    float k = in_box(at, c.rect);
    for (uint i = c.first; i < c.first + c.count && k > 0; i++) {
        Hole h = holes[i];
        float a;
        if ((h.kind & MASKED) != 0) {
            bool in_it = all(greaterThan(at, h.rect.xy)) && all(lessThan(at, h.rect.zw));
            a = in_it ? wound(texelFetch(sums, ivec2(at + h.mask), 0).r, h.kind) : 0;
        } else a = in_round_box(into(at, h.turn), h.rect, h.radii);
        k *= (h.kind & 1) != 0 ? 1 - a : a;
    }
    return k;
}

#ifdef shape_corner
layout(location = 0) flat out uint id;
void main() {
    Shape s = shapes[gl_InstanceIndex];
    vec2 k = corner_of(gl_VertexIndex);
    vec4 r = s.outer_ + vec4(-1, -1, 1, 1);
    vec2 p;
    if (s.turn.y == 0) {
        vec4 c = clips[s.clip].rect;
        vec2 lo = max(r.xy + s.turn.zw, floor(c.xy)), hi = min(r.zw + s.turn.zw, ceil(c.zw));
        p = mix(lo, max(lo, hi), k);
    } else {
        vec2 q = mix(r.xy, r.zw, k);
        p = vec2(q.x * s.turn.x - q.y * s.turn.y, q.x * s.turn.y + q.y * s.turn.x) + s.turn.zw;
    }
    gl_Position = on_screen(p);
    id = gl_InstanceIndex;
}
#endif

#ifdef shape_pixel
layout(location = 0) flat in uint id;
layout(location = 0) out vec4 color;
vec4 gradient(vec2 q, Shape s) {
    uint paint = s.kind & PAINT;
    float t;
    if (paint == 2) t = q.x;
    else if (paint == 3) t = length(q) * s.part.x + s.part.y;
    else {
        float turn = atan(q.y, q.x) / (2 * PI);
        t = (turn < 0 ? turn + 1 : turn) * s.part.x + s.part.y;
    }
    uint tile = (s.kind >> 8) & 3;
    if (tile == 3 && (t < 0 || t > 1)) return vec4(0);
    if (tile == 1) t = fract(t);
    if (tile == 2) { t = mod(abs(t), 2); t = t > 1 ? 2 - t : t; }
    uint at = uint(s.info.x), n = uint(s.info.y), i = 0;
    while (i < n && t >= stops[at + i].at) i++;
    vec4 c;
    if (i == 0) c = stops[at].color;
    else if (i == n) c = stops[at + n - 1].color;
    else {
        Stop a = stops[at + i - 1], b = stops[at + i];
        c = mix(a.color, b.color, (t - a.at) / (b.at - a.at));
    }
    if ((s.kind & ALPHA_LAST) != 0) c.rgb *= c.a;
    return c;
}
vec4 picture(vec2 q, Shape s) {
    q = clamp(q, s.part.xy, s.part.zw);
    if ((s.kind & NEAREST) != 0) q = floor(q) + 0.5;
    vec2 uv = q * s.info.xy;
    switch ((s.kind >> 8) & 3) {
        case 0: return textureLod(sampler2D(image, samplers[0]), uv, s.info.z);
        case 1: return textureLod(sampler2D(image, samplers[1]), uv, s.info.z);
        case 2: return textureLod(sampler2D(image, samplers[2]), uv, s.info.z);
        default: return textureLod(sampler2D(image, samplers[3]), uv, s.info.z);
    }
}
void main() {
    Shape s = shapes[id];
    vec2 at = gl_FragCoord.xy + f.origin;
    float k;
    if ((s.kind & MASKED) != 0) k = in_box(at, s.outer_) * wound(texelFetch(sums, ivec2(at + s.mask), 0).r, s.kind);
    else {
        vec2 p = into(at, s.turn);
        k = in_round_box(p, s.outer_, s.outer_r);
        if (s.inner_.x < s.inner_.z) k = max(0.0, k - in_round_box(p, s.inner_, s.inner_r));
        if ((s.kind & HARD) != 0) k = holds(p, s.outer_, s.outer_r) && !(s.inner_.x < s.inner_.z && holds(p, s.inner_, s.inner_r)) ? 1 : 0;
        if ((s.kind & CENTERS) != 0) k = all(greaterThanEqual(p, s.outer_.xy)) && all(lessThan(p, s.outer_.zw)) ? 1 : 0;
    }
    k *= let_through(s.clip, at);
    uint paint = s.kind & PAINT;
    if (paint == 0) {
        color = s.color * k;
        return;
    }
    vec2 q = vec2(dot(s.to_paint.xz, at), dot(s.to_paint.yw, at)) + s.paint_at;
    if (paint == 5) color = s.color * picture(q, s).a * k;
    else color = (paint == 1 ? picture(q, s) : gradient(q, s)) * s.color.a * k;
}
#endif

#ifdef glyph_corner
layout(location = 0) out vec2 texel;
layout(location = 1) flat out vec4 its_color;
layout(location = 2) flat out uint clip;
layout(location = 3) flat out uint kind;
void main() {
    Glyph g = glyphs[gl_InstanceIndex];
    vec4 c = clips[g.clip].rect;
    vec2 lo = max(g.at, floor(c.xy)), hi = min(g.at + vec2(g.size & 0xffff, g.size >> 16), ceil(c.zw));
    vec2 p = mix(lo, max(lo, hi), corner_of(gl_VertexIndex));
    gl_Position = on_screen(p);
    texel = p - g.at + vec2(g.from & 0xffff, g.from >> 16);
    its_color = unpackUnorm4x8(g.color);
    clip = g.clip;
    kind = g.kind;
}
#endif

#ifdef glyph_pixel
layout(location = 0) in vec2 texel;
layout(location = 1) flat in vec4 its_color;
layout(location = 2) flat in uint clip;
layout(location = 3) flat in uint kind;
layout(location = 0) out vec4 color;
void main() {
    float k = let_through(clip, gl_FragCoord.xy + f.origin);
    ivec2 t = ivec2(texel);
    if (kind == 1) color = texelFetch(colors, t, 0) * its_color.a * k;
    else color = its_color * texelFetch(image, t, 0).r * k;
}
#endif

// Many equal dots, round or square.
#ifdef dot_corner
layout(location = 0) flat out vec2 middle;
void main() {
    vec2 at = f.m * points[gl_InstanceIndex] + f.t;
    gl_Position = on_screen(at + (corner_of(gl_VertexIndex) * 2 - 1) * (f.half_size + 1));
    middle = at;
}
#endif

#ifdef dot_pixel
layout(location = 0) flat in vec2 middle;
layout(location = 0) out vec4 color;
void main() {
    vec2 at = gl_FragCoord.xy + f.origin;
    vec4 r = vec4(middle - f.half_size, middle + f.half_size);
    float k = in_round_box(at, r, vec4(f.round_ != 0 ? f.half_size : 0));
    color = f.color * k * let_through(f.clip, at);
}
#endif

// ---- Masks: what paths cover, worked out in a texture of their own before the drawing begins.
// `box` is the part of the device a piece may touch, `shift` moves it to its place in the texture.

#if defined(pen_corner) || defined(edge_corner)
layout(location = 0) flat out uint id;
void piece_at(vec2 lo, vec2 hi, Piece p) {
    vec2 q = mix(lo, max(lo, hi), corner_of(gl_VertexIndex));
    gl_Position = on_screen(q + p.shift);
    id = gl_InstanceIndex;
}
#endif
#if defined(pen_pixel) || defined(edge_pixel)
layout(location = 0) flat in uint id;
layout(location = 0) out vec4 sum;
#endif

#ifdef pen_corner
void main() {
    Piece p = pieces[gl_InstanceIndex];
    float w = p.half_width + 1;
    piece_at(max(min(p.a, p.b) - w, p.box.xy), min(max(p.a, p.b) + w, p.box.zw), p);
}
#endif

#ifdef pen_pixel
// A piece of a pen's stroke: all that is within `half_width` of the line from `a` to `b`. The
// farthest reach of all pieces counts, so that they join without seams.
float pen_reach(vec2 at, vec2 a, vec2 b, float half_width, out float t) {
    vec2 d = b - a, q = at - a;
    float len = dot(d, d);
    t = len > 0 ? saturate(dot(q, d) / len) : 0;
    float away = length(q - d * t);
    return saturate(min(away + 0.5, half_width) - max(away - 0.5, -half_width));
}
void main() {
    Piece p = pieces[id];
    vec2 at = gl_FragCoord.xy - p.shift;
    float t;
    float k = pen_reach(at, p.a, p.b, p.half_width, t);
    if (p.turns > 0 && t < 1) {
        // Inside of a corner, both lines cover their part of the pixel
        float u, j = pen_reach(at, p.b, p.next, p.half_width, u);
        if (u > 0) k += j - k * j;
    }
    sum = vec4(k);
}
#endif

// One edge of an outline: what lies to its right gets its height, downwards positive. Summed up,
// a pixel has the winding number of the outline times the share that is covered.
#ifdef edge_corner
void main() {
    Piece p = pieces[gl_InstanceIndex];
    vec2 lo = max(floor(min(p.a, p.b)), p.box.xy);
    piece_at(lo, vec2(p.box.z, min(ceil(max(p.a.y, p.b.y)), p.box.w)), p);
}
#endif

#ifdef edge_pixel
float half_square(float v) { return v <= 0 ? 0 : v >= 1 ? v - 0.5 : v * v * 0.5; }
void main() {
    Piece p = pieces[id];
    vec2 at = gl_FragCoord.xy - p.shift - 0.5;
    float y0 = clamp(p.a.y, at.y, at.y + 1), y1 = clamp(p.b.y, at.y, at.y + 1);
    float slope = (p.b.x - p.a.x) / (p.b.y - p.a.y);
    float v0 = at.x + 1 - (p.a.x + (y0 - p.a.y) * slope), v1 = at.x + 1 - (p.a.x + (y1 - p.a.y) * slope);
    float share = abs(v1 - v0) < 1e-3 ? saturate((v0 + v1) * 0.5) : (half_square(v1) - half_square(v0)) / (v1 - v0);
    sum = vec4((y1 - y0) * share);
}
#endif
