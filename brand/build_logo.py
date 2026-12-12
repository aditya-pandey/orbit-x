# Builds every orbit experience logo file from one drawing, so they can't
# drift apart. Letters are outlined from Manrope (SIL Open Font License):
#   python3 brand/build_logo.py <folder with Manrope_800ExtraBold.ttf and Manrope_500Medium.ttf>
import math, pathlib, struct, sys
ROOT = pathlib.Path(__file__).parent.parent
APP = ROOT / "public/app/brand"
INDIGO, NIGHT, GOLD, WHITE, SOFT, MUTED = "#171C8F", "#01044B", "#F7A21B", "#FFFFFF", "#B9BDF0", "#555A78"

# ---------- Letters: reads outlines straight from the font file ----------
class Font:
    def __init__(self, path):
        d = self.d = pathlib.Path(path).read_bytes()
        n = struct.unpack(">H", d[4:6])[0]
        self.t = {d[12+16*i:16+16*i].decode(): struct.unpack(">II", d[20+16*i:28+16*i]) for i in range(n)}
        h = self.t["head"][0]; self.upm = struct.unpack(">H", d[h+18:h+20])[0]; self.long = struct.unpack(">h", d[h+50:h+52])[0]
        self.nh = struct.unpack(">H", d[self.t["hhea"][0]+34:self.t["hhea"][0]+36])[0]
        c = self.t["cmap"][0]
        for i in range(struct.unpack(">H", d[c+2:c+4])[0]):
            off = c + struct.unpack(">I", d[c+8+8*i:c+12+8*i])[0]
            if struct.unpack(">H", d[off:off+2])[0] == 4: self.sub = off
    def gid(self, ch):
        d, o, u = self.d, self.sub, ord(ch); s = struct.unpack(">H", d[o+6:o+8])[0] // 2
        g = lambda base, i: struct.unpack(">H", d[base+2*i:base+2*i+2])[0]
        for i in range(s):
            if g(o+14, i) >= u:
                start, delta, ro = g(o+16+2*s, i), g(o+16+4*s, i), g(o+16+6*s, i)
                if ro == 0: return (u + delta) & 0xFFFF
                p = o+16+6*s+2*i + ro + 2*(u-start); return (struct.unpack(">H", d[p:p+2])[0] + delta) & 0xFFFF
    def advance(self, g):
        h = self.t["hmtx"][0] + 4*min(g, self.nh-1); return struct.unpack(">H", self.d[h:h+2])[0]
    def contours(self, g):
        d, l = self.d, self.t["loca"][0]
        a, b = struct.unpack(">II", d[l+4*g:l+4*g+8]) if self.long else [2*x for x in struct.unpack(">HH", d[l+2*g:l+2*g+4])]
        if a == b: return []
        p = self.t["glyf"][0] + a; nc = struct.unpack(">h", d[p:p+2])[0]; p += 10
        if nc < 0:
            out = []
            while True:
                fl, sub = struct.unpack(">HH", d[p:p+4]); p += 4
                dx, dy = struct.unpack(">hh" if fl & 1 else ">bb", d[p:p+(4 if fl & 1 else 2)]); p += 4 if fl & 1 else 2
                p += 2 if fl & 8 else 4 if fl & 0x40 else 8 if fl & 0x80 else 0
                out += [[(x+dx, y+dy, on) for x, y, on in c] for c in self.contours(sub)]
                if not fl & 0x20: return out
        ends = struct.unpack(f">{nc}H", d[p:p+2*nc]); p += 2*nc; p += 2 + struct.unpack(">H", d[p:p+2])[0]
        n, flags = ends[-1] + 1, []
        while len(flags) < n:
            f = d[p]; p += 1; flags.append(f)
            if f & 8: flags += [f] * d[p]; p += 1
        def axis(short, same):
            nonlocal p; v, out = 0, []
            for f in flags:
                if f & short: v += d[p] if f & same else -d[p]; p += 1
                elif not f & same: v += struct.unpack(">h", d[p:p+2])[0]; p += 2
                out.append(v)
            return out
        xs = axis(2, 16); ys = axis(4, 32); pts = [(x, y, f & 1) for x, y, f in zip(xs, ys, flags)]
        return [pts[(ends[i-1]+1 if i else 0):e+1] for i, e in enumerate(ends)]

def path(contour, s, ox, oy):
    f = lambda x, y: f"{ox+x*s:.2f} {oy-y*s:.2f}"
    c = contour if contour[0][2] else contour[1:] + contour[:1]
    if not c[0][2]: c = [((c[0][0]+c[-1][0])/2, (c[0][1]+c[-1][1])/2, 1)] + c
    out, i, n = "M" + f(*c[0][:2]), 1, len(c)
    while i <= n:
        x, y, on = c[i % n]
        if on: out += ("L" + f(x, y)) if i < n else ""; i += 1
        else:
            nx, ny, non = c[(i+1) % n]
            ex, ey = (nx, ny) if non else ((x+nx)/2, (y+ny)/2)
            out += f"Q{f(x, y)} {f(ex, ey)}"; i += 2 if non else 1
    return out + "Z"

def word(font, text, size, x, base, tracking):
    """Outlines of a word. Square dots on i become round ones, returned separately."""
    s, d, dots = size / font.upm, "", []
    for ch in text:
        g = font.gid(ch)
        for c in font.contours(g):
            ys, xs = [p[1] for p in c], [p[0] for p in c]
            if ch == "i" and min(ys) > font.upm * 0.5:
                r = (max(xs)-min(xs)) / 2 * 1.08
                dots.append((round(x + (max(xs)+min(xs))/2*s, 2), round(base - (max(ys)+min(ys))/2*s, 2), round(r*s, 2)))
            else: d += path(c, s, x, base)
        x += font.advance(g)*s + tracking*size
    return d, dots, x

# ---------- The mark ----------
def pt(cx, cy, r, deg): a = math.radians(deg); return f"{cx+r*math.cos(a):.2f} {cy+r*math.sin(a):.2f}"
def arc(cx, R, r, a, b): return f"M{pt(cx,128,R,a)}A{R} {R} 0 0 1 {pt(cx,128,R,b)}L{pt(cx,128,r,b)}A{r} {r} 0 0 0 {pt(cx,128,r,a)}Z"
def mark(ink, small=False, gold=GOLD):
    # Two orbits share one point and make an x. Same ring and dot as the orbit
    # app (R 106, r 54, dot 26). Below 32 px the strokes and the gap get heavier.
    R, r, dot, gap = (108, 50, 28, 35) if small else (106, 54, 26, 30)
    left, right, mid = 128 - 13 + (R-r)/2 - R, 128 - 13 - (R-r)/2 + R, (R+r)/2
    return f'<path fill="{ink}" d="{arc(left,R,r,-90,90)}{arc(right,R,r,90,270-gap)}"/><circle cx="{right:g}" cy="{128-mid:g}" r="{dot}" fill="{gold}"/>'

def save(path_, w, h, body, title="orbit experience"):
    path_.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w:g} {h:g}" role="img"><title>{title}</title>{body}</svg>\n')

def lockup(name, ink, second, bold, medium):
    d1, dots1, x = word(bold, "orbit", 150, 262, 182, -0.03)
    d2, dots2, x = word(medium, "experience", 150, x + 34, 182, -0.03)
    c = lambda dots, fill: "".join(f'<circle cx="{a}" cy="{b}" r="{r}" fill="{fill}"/>' for a, b, r in dots)
    save(APP / name, round(x + 22), 256, mark(ink) + f'<path fill="{ink}" d="{d1}"/>{c(dots1, GOLD)}<path fill="{second}" d="{d2}"/>{c(dots2, second)}')

if __name__ == "__main__":
    fonts = pathlib.Path(sys.argv[1]); find = lambda n: Font(next(fonts.rglob(n)))
    bold, medium = find("Manrope_800ExtraBold.ttf"), find("Manrope_500Medium.ttf")
    save(APP / "orbit-symbol.svg", 256, 256, mark(INDIGO))
    save(APP / "orbit-symbol-reversed.svg", 256, 256, mark(WHITE))
    save(APP / "orbit-symbol-mono.svg", 256, 256, mark("#000000", gold="#000000"))
    # Tab icon: the small-size drawing on the orbit night square.
    save(APP / "orbit-favicon.svg", 256, 256, f'<rect width="256" height="256" rx="57.6" fill="{NIGHT}"/><g transform="translate(128 128) scale(.74) translate(-128 -128)">{mark(WHITE, small=True)}</g>')
    lockup("orbit-experience-lockup-light.svg", INDIGO, MUTED, bold, medium)
    lockup("orbit-experience-lockup-dark.svg", WHITE, SOFT, bold, medium)
