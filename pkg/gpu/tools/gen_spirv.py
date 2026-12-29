#!/usr/bin/env python3
"""Writes pkg/gpu/program_spirv.blood from program.glsl. Needs glslc (shaderc): python3 -I pkg/gpu/tools/gen_spirv.py"""
import pathlib, struct, subprocess, tempfile

here = pathlib.Path(__file__).resolve().parent.parent
words = []
for what in ["shape", "glyph", "dot", "pen", "edge"]:
    for name, stage in [(what + "_corner", "vertex"), (what + "_pixel", "fragment")]:
        with tempfile.NamedTemporaryFile() as out:
            subprocess.run(["glslc", "--target-env=vulkan1.3", "-O", "-Werror", "-fshader-stage=" + stage, "-D" + name, "-x", "glsl", str(here / "program.glsl"), "-o", out.name], check=True)
            code = pathlib.Path(out.name).read_bytes()
        padded = name.encode() + b"\0" * (-len(name) % 4)
        words += [len(name), *struct.unpack(f"<{len(padded) // 4}I", padded), len(code) // 4, *struct.unpack(f"<{len(code) // 4}I", code)]
rows = [", ".join(map(str, words[i:i + 16])) for i in range(0, len(words), 16)]
(here / "program_spirv.blood").write_text(
    "/// `program.glsl`, compiled. Made by tools/gen_spirv.py: every program with its name, as `new_library_of_words` reads them.\nnamespace gpu\n\n"
    f"const PROGRAM_SPIRV: [u32; {len(words)}] = [\n    " + ",\n    ".join(rows) + ",\n]\n")
print(len(words), "words")
