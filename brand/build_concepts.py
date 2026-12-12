# Draws the three sibling-mark concepts from the orbit app's own geometry:
# 256 grid, ring weight 52, marigold dot radius 26 at half past one.
import math, pathlib
OUT = pathlib.Path(__file__).parent / "concepts"
def pt(cx, cy, r, deg):
    a = math.radians(deg); return f"{cx + r*math.cos(a):.2f} {cy + r*math.sin(a):.2f}"
# A ring segment from angle a to b (degrees, clockwise on screen).
def arc(cx, cy, R, r, a, b):
    big = 1 if (b - a) % 360 > 180 else 0
    return f"M{pt(cx,cy,R,a)} A{R} {R} 0 {big} 1 {pt(cx,cy,R,b)} L{pt(cx,cy,r,b)} A{r} {r} 0 {big} 0 {pt(cx,cy,r,a)} Z"
def svg(name, title, paths, dot, ink="#171C8F", gold="#F7A21B"):
    body = "".join(f'<path d="{p}"/>' for p in paths)
    x, y, r = dot
    (OUT / f"{name}.svg").write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" role="img" aria-label="{title}"><g fill="{ink}">{body}</g><circle cx="{x}" cy="{y}" r="{r}" fill="{gold}"/></svg>\n')

# A. Crossing: two orbits pass through the same point and make an x, for
# experience. The x's upper-right tip is the person, as in the orbit app:
# same ring (R 106, r 54), same dot (26), same 33 degree gap around it.
def crossing(name, spread, dx, waist=52, R=106, r=54, dot=26, gap=33, ink="#171C8F"):
    left, right = 128 + waist/2 - R + dx, 128 - waist/2 + R + dx
    mid = (R + r) / 2
    svg(name, "orbit experience", [arc(left,128,R,r,-spread,spread), arc(right,128,R,r,180-spread,180+spread-gap)],
        (round(right + mid*math.cos(math.radians(180+spread)),2), round(128 + mid*math.sin(math.radians(180+spread)),2), dot), ink)
crossing("a-crossing-v2", 90, -13)
crossing("a-crossing-v3", 75, -6)
crossing("a-crossing-v4", 90, -13, R=108, r=50, waist=58, dot=29, gap=38)
# B. Reading: the orbit ring with a second, shorter orbit inside it, like a dial.
svg("b-reading", "orbit experience, concept B",
    [arc(128,128,108,74,-12,282), arc(128,128,56,22,-45,180)], (204.4,51.6,24))
# C. Focus: the person moves to the centre and the orbit opens around them.
svg("c-focus", "orbit experience, concept C",
    [arc(128,128,106,62,-70,20), arc(128,128,106,62,50,140), arc(128,128,106,62,170,260)], (128,128,28))
