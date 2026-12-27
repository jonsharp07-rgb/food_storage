"""Generate the PNG app icons (matches icons/icon.svg). Standard library only.

Usage: python tools/make_icons.py
"""
import math
import os
import struct
import zlib

GREEN = (0x2F, 0x6B, 0x3A)
GOLD = (0xE9, 0xC4, 0x6A)
WHITE = (0xFF, 0xFF, 0xFF)
LABEL = (0xCF, 0xE8, 0xC9)

# (x, y, w, h, radius, color) in a 512x512 design space, drawn in order.
JAR = [
    (176, 100, 160, 50, 12, GOLD),
    (160, 146, 192, 30, 8, WHITE),
    (132, 170, 248, 250, 40, WHITE),
    (132, 250, 248, 90, 0, LABEL),
    (172, 282, 168, 10, 5, GREEN),
    (172, 302, 110, 10, 5, GREEN),
]


def rrect_sd(px, py, x, y, w, h, r):
    cx, cy = x + w / 2, y + h / 2
    qx = abs(px - cx) - (w / 2 - r)
    qy = abs(py - cy) - (h / 2 - r)
    outside = math.hypot(max(qx, 0), max(qy, 0))
    inside = min(max(qx, qy), 0)
    return outside + inside - r


def render(size, maskable=False, rounded=True):
    scale = size / 512.0
    # Maskable icons need the artwork inside the central 80% safe zone.
    content = 0.72 if maskable else 1.0
    offset = 256 * (1 - content)
    shapes = [(0, 0, 512, 512, 96 if (rounded and not maskable) else 0, GREEN)]
    for (x, y, w, h, r, c) in JAR:
        shapes.append((offset + x * content, offset + y * content, w * content, h * content, r * content, c))

    rows = []
    for j in range(size):
        row = bytearray([0])
        py = (j + 0.5) / scale
        for i in range(size):
            px = (i + 0.5) / scale
            cr = cg = cb = ca = 0.0
            for (x, y, w, h, r, c) in shapes:
                cov = min(1.0, max(0.0, 0.5 - rrect_sd(px, py, x, y, w, h, r) * scale))
                if cov <= 0:
                    continue
                cr = c[0] * cov + cr * (1 - cov)
                cg = c[1] * cov + cg * (1 - cov)
                cb = c[2] * cov + cb * (1 - cov)
                ca = cov + ca * (1 - cov)
            if ca > 0:
                row += bytes((round(cr / ca), round(cg / ca), round(cb / ca), round(ca * 255)))
            else:
                row += b"\x00\x00\x00\x00"
        rows.append(bytes(row))
    return write_png(size, b"".join(rows))


def write_png(size, raw):
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def main():
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
    targets = {
        "icon-192.png": render(192),
        "icon-512.png": render(512),
        "icon-maskable-512.png": render(512, maskable=True),
        "apple-touch-icon.png": render(180, rounded=False),
    }
    for name, data in targets.items():
        with open(os.path.join(out, name), "wb") as f:
            f.write(data)
        print("wrote", name, len(data), "bytes")


if __name__ == "__main__":
    main()
