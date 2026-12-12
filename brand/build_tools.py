# Draws the thirteen tool marks of orbit experience. Run: python3 brand/build_tools.py
#
# One idea for the family: the marigold dot is the person, and it never moves.
# It sits at half past one, where it sits in the orbit mark. The flat ink
# shape beside it is what that tool does for them. Grid: 256 square.
import math, pathlib
APP = pathlib.Path(__file__).parent.parent / "public/app/brand"
INDIGO, NIGHT, GOLD, WHITE = "#171C8F", "#01044B", "#F7A21B", "#FFFFFF"
X, Y, DOT, W = 184.6, 71.4, 30, 40      # the person, and the stroke

def band(d, w=W): return f'<path fill="none" stroke="INK" stroke-width="{w:g}" d="{d}"/>'
def disc(x, y, r): return f'<circle fill="INK" cx="{x:g}" cy="{y:g}" r="{r:g}"/>'
def solid(d): return f'<path fill="INK" d="{d}"/>'
def arc(cx, cy, r, a, b):
    p = lambda deg: f"{cx + r*math.cos(math.radians(deg)):.2f} {cy + r*math.sin(math.radians(deg)):.2f}"
    return f"M{p(a)}A{r:g} {r:g} 0 {int(b-a > 180)} 1 {p(b)}"
def bars(*items): return solid("".join(f"M{x:g} {top:g}h{W}V222h-{W}Z" for x, top in items))

MARKS = {
    # What a person's work gives off, heard further and further away.
    "signals":  band(arc(X, Y, 74, 90, 180), 36) + band(arc(X, Y, 132, 90, 180), 36),
    # The same person, found in every app they use.
    "graph":    band(f"M{X} {Y}L62 98L148 202Z", 20) + disc(62, 98, 34) + disc(148, 202, 34),
    # A whole workforce, seen by its parts.
    "profiles": band(arc(128, 128, 80, 2, 84) + arc(128, 128, 80, 96, 174) + arc(128, 128, 80, 186, 268), 44),
    # A reading that rises to the person.
    "pulse":    bars((36, 166), (100, 136), (X - W/2, 118)),
    # One person among others like them.
    "cohorts":  disc(X - 113, Y, 38) + disc(X - 113, Y + 113, 38) + disc(X, Y + 113, 38),
    # A small push, in the right direction.
    "nudges":   band("M36 126H130V220", 44),
    # Round, and round again.
    "loops":    band("M202 136A79 79 0 0 1 44 136A50 50 0 0 1 144 136A23 23 0 0 1 98 136", 29),
    # The way from here to there.
    "journeys": band(f"M56 204H120A64.6 64.6 0 0 0 {X} 139.4V118") + disc(56, 204, 34),
    # The same way, made hard work.
    "friction": band("M32 214L72 140L114 196L154 122", 36),
    # Any question, asked of the data: two axes and what lands between them.
    "explore":  band("M44 60V212H196", 36) + disc(104, 156, 26) + disc(150, 120, 22),
    # One person, in focus: the frame's last corner is the person.
    # Who looks, and at what: an eye on the app.
    "traffic":  band("M30 154Q110 74 190 154Q110 234 30 154Z", 26) + disc(110, 154, 26),
    "people":   band("M40 96V40H96", 30) + band("M40 160V216H96", 30) + band("M160 216H216V160", 30),
    # Cover, with room for the person in it.
    "trust":    solid("M40 44H138.4A52 52 0 0 0 200 121V130C200 178 164 212 120 230C76 212 40 178 40 130Z"),
}

def body(name, ink): return MARKS[name].replace("INK", ink) + f'<circle cx="{X}" cy="{Y}" r="{DOT}" fill="{GOLD}"/>'
def save(file, name, inner):
    (APP / file).write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" role="img"><title>orbit {name}</title>{inner}</svg>\n')

for name in MARKS:
    save(f"tool-{name}.svg", name, body(name, INDIGO))
    save(f"tool-{name}-reversed.svg", name, body(name, WHITE))
    # On the night square, as the app icon: for the page's tab and large headings.
    save(f"tool-{name}-tile.svg", name, f'<rect width="256" height="256" rx="57.6" fill="{NIGHT}"/><g transform="translate(128 128) scale(.66) translate(-124 -132)">{body(name, WHITE)}</g>')
