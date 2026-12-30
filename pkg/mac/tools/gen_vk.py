#!/usr/bin/env python3
"""Writes pkg/mac/native/vk.h: the parts of Khronos's Vulkan headers that vulkan.c names, so that a build needs none installed.

    python3 -I pkg/mac/tools/gen_vk.py VULKAN_HEADERS      a checkout or an unpacked archive of KhronosGroup/Vulkan-Headers"""
import pathlib, re, sys

here = pathlib.Path(__file__).resolve().parent.parent / "native"
root = pathlib.Path(sys.argv[1]) / "include/vulkan"
text = (root / "vulkan_core.h").read_text() + (root / "vulkan_xlib.h").read_text()
text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
text = re.sub(r"//[^\n]*", "", text)
items, lines, i = [], text.split("\n"), 0  # (names, text)
values = {}  # a value of an enum: its enum, its line
while i < len(lines):
    line = lines[i]
    if m := re.match(r"#define (VK_\w+)(\(.*?\))?\s", line):
        whole = line
        while whole.endswith("\\"):
            i += 1
            whole += "\n" + lines[i]
        items.append(([m[1]], whole))
    elif re.match(r"typedef (struct|union|enum) \w+ \{|struct \w+ \{", line):
        whole = line
        while not lines[i].startswith("}"):
            i += 1
            whole += "\n" + lines[i]
        names = re.findall(r"^typedef \w+ (\w+)", whole) + re.findall(r"\} (\w+);", whole)
        items.append((list(set(names)), whole))
    elif line.startswith("typedef") or line.startswith("VK_DEFINE") or line.startswith("static const"):
        whole = line
        while ";" not in whole and not whole.startswith("VK_DEFINE") and i + 1 < len(lines):
            i += 1
            whole += "\n" + lines[i]
        m = re.search(r"VKAPI_PTR \*(\w+)\)", whole) or re.match(r"VK_DEFINE\w+\((\w+)\)", whole) or re.match(r"static const \w+ (\w+)", whole) or re.search(r"(\w+);\s*$", whole)
        if m: items.append(([m[1]], whole))
    i += 1
where = {}
for n, (names, whole) in enumerate(items):
    for name in names: where.setdefault(name, n)
    if whole.startswith("typedef enum"):
        for v in re.findall(r"^\s+(VK_\w+) =", whole, re.M): values[v] = n
source = (here / "vulkan.c").read_text()
wanted = set(re.findall(r"\bVK_\w+|\bVk\w+|\bPFN_vk\w+", source)) | {"PFN_" + f for f in re.findall(r"\bX\((vk\w+)\)", source)}
wanted |= {"PFN_" + f for f in re.findall(r"\bvk[A-Z]\w+", source)}
kept, todo, used = set(), list(wanted), set(wanted)
while todo:
    name = todo.pop()
    n = where.get(name, values.get(name))
    if n is None or n in kept: continue
    kept.add(n)
    whole = items[n][1]
    if whole.startswith("typedef enum"): continue
    for more in re.findall(r"\bVK_\w+|\bVk\w+|\bPFN_vk\w+", whole):
        if more not in used:
            used.add(more)
            todo.append(more)
def shown(n):
    whole = items[n][1]
    if not whole.startswith("typedef enum"): return whole
    # Values nobody names, but for the last, which gives the type its size
    rows = [r for r in whole.split("\n")[1:-1] if (m := re.match(r"\s+(VK_\w+)", r)) and (m[1] in used or "MAX_ENUM" in m[1])]
    # A value that stands for another
    for r in list(rows):
        if (m := re.search(r"= (VK_\w+)", r)) and m[1] not in used:
            rows.insert(0, next(x for x in whole.split("\n") if re.match(r"\s+" + m[1] + r" =", x)))
    return whole.split("\n")[0] + "\n" + "\n".join(rows) + "\n" + whole.split("\n")[-1]
version = re.search(r"VK_HEADER_VERSION (\d+)", (root / "vulkan_core.h").read_text())[1]
out = f"""// The parts of the Vulkan headers 1.4.{version} that vulkan.c names. Made by pkg/mac/tools/gen_vk.py.
// Copyright 2015-2026 The Khronos Group Inc.
// SPDX-License-Identifier: Apache-2.0
#pragma once
#include <stddef.h>
#include <stdint.h>
#define VKAPI_ATTR
#define VKAPI_CALL
#define VKAPI_PTR
#define VK_NULL_HANDLE ((void*)0)
#define VK_DEFINE_NON_DISPATCHABLE_HANDLE(object) typedef struct object##_T* object;
typedef struct _XDisplay Display;
typedef unsigned long Window;
typedef unsigned long VisualID;
"""
out += "\n".join(shown(n) for n in sorted(kept)) + "\n"
(here / "vk.h").write_text(re.sub(r"\n\s*\n+", "\n", out))
missing = [w for w in sorted(wanted) if w not in where and w not in values]
print(len(out.split("\n")), "lines; not found:", missing)
