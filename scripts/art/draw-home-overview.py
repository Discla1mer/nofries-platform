"""Draws the homepage dashboard picture (images/home/overview.webp) as paper cards.

Figures match the fictional demo business. To redraw:
  python3 scripts/art/draw-home-overview.py /tmp/overview.html
  node scripts/art/render-html.js /tmp/overview.html /tmp/overview.png 2200 1560
then crop to the drawn area (PIL getbbox() plus about 10px) and save 1320px wide as WebP.
"""
import math, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
TEXTURE = 'file://' + os.path.join(ROOT, 'images', 'paper-texture.webp')
FONT = 'file://' + os.path.join(ROOT, 'assets', 'fonts', 'fraunces-latin-opsz-normal.woff2')

W, H = 1100, 780
INK = '#3b2a17'        # pencil brown-black
BROWN = '#6b4a14'      # "yes / in place"
MUSTARD = '#d2a447'    # "partial"
RED = '#8a2b21'        # "no"
GREY = '#b9ab95'       # "to confirm"
TRACK = '#e6dccb'
CARD = '#fbf5e6'
KRAFT = '#ecd79e'


def polar(cx, cy, r, deg):
    a = math.radians(deg)
    return cx + r * math.cos(a), cy + r * math.sin(a)


def arc(cx, cy, r, a0, a1):
    x0, y0 = polar(cx, cy, r, a0)
    x1, y1 = polar(cx, cy, r, a1)
    large = 1 if (a1 - a0) % 360 > 180 else 0
    return f'M{x0:.1f},{y0:.1f} A{r},{r} 0 {large} 1 {x1:.1f},{y1:.1f}'


def stroke_arc(cx, cy, r, a0, a1, colour, width, extra=''):
    return (f'<path d="{arc(cx, cy, r, a0, a1)}" fill="none" stroke="{colour}" '
            f'stroke-width="{width}" stroke-linecap="round" {extra}/>')


def ring(cx, cy, r, w, segments):
    """segments: list of (fraction, colour, extra)."""
    out = [f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="none" stroke="{TRACK}" stroke-width="{w}"/>']
    start = -90
    for frac, colour, extra in segments:
        if frac <= 0:
            continue
        end = start + 360 * frac - 0.01
        out.append(f'<path d="{arc(cx, cy, r, start, end)}" fill="none" stroke="{colour}" stroke-width="{w}" {extra}/>')
        start = end
    # pencil outline on both edges
    out.append(f'<circle cx="{cx}" cy="{cy}" r="{r + w / 2}" fill="none" stroke="{INK}" stroke-width="2" opacity=".75" filter="url(#rough)"/>')
    out.append(f'<circle cx="{cx}" cy="{cy}" r="{r - w / 2}" fill="none" stroke="{INK}" stroke-width="2" opacity=".75" filter="url(#rough)"/>')
    return '\n'.join(out)


def card(x, y, w, h, rot, fill, body, tape=True):
    cx, cy = x + w / 2, y + h / 2
    tape_svg = ''
    if tape:
        tape_svg = (f'<rect x="{cx - 46}" y="{y - 16}" width="92" height="30" fill="#efe3c4" opacity=".82" '
                    f'transform="rotate({-rot * 2 + 3} {cx} {y})" filter="url(#tape)"/>')
    return f'''
<g transform="rotate({rot} {cx} {cy})">
  <rect x="{x + 4}" y="{y + 9}" width="{w}" height="{h}" rx="6" fill="#3a2a12" opacity=".16" filter="url(#shadow)"/>
  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="{fill}"/>
  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="url(#paper)" opacity=".3" style="mix-blend-mode:multiply"/>
  <rect x="{x + 1.5}" y="{y + 1.5}" width="{w - 3}" height="{h - 3}" rx="6" fill="none" stroke="{INK}" stroke-width="2.2" opacity=".8" filter="url(#rough)"/>
  {body}
  {tape_svg}
</g>'''


def label(x, y, text, size=19, weight=600, colour=INK, family='Inter', anchor='start', extra=''):
    return (f'<text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" '
            f'fill="{colour}" text-anchor="{anchor}" {extra}>{text}</text>')


def serif(x, y, text, size, anchor='start', colour=INK, weight=700):
    return label(x, y, text, size, weight, colour, "Fraunces", anchor, 'font-variation-settings="\'opsz\' 72"')


def pencil_line(x0, y0, x1, y1, colour=INK, width=2, opacity=.7):
    return (f'<path d="M{x0},{y0} L{x1},{y1}" stroke="{colour}" stroke-width="{width}" '
            f'stroke-linecap="round" opacity="{opacity}" filter="url(#rough)"/>')


def pill(x, y, w, text):
    return (f'<rect x="{x}" y="{y}" width="{w}" height="44" rx="22" fill="none" stroke="{INK}" stroke-width="2" filter="url(#rough)"/>'
            + label(x + 20, y + 28, text, 17, 600))


# Mockup match (9 Dec 2026, #1476): three cream paper cards fanned and overlapping, as in the
# approved Nano Banana mockup: the NCSC check gauge, the checks status and the priority gaps.
# Figures and gap names are the fictional demo business's own (Brightwater Joinery, /try).
MUST_DARK, MUST_LIGHT = '#c48d2a', '#e2b552'


def checkbox(x, y, ticked):
    box = f'<rect x="{x}" y="{y - 15}" width="17" height="17" rx="3" fill="{"#f1dfae" if ticked else "none"}" stroke="{INK}" stroke-width="1.8" filter="url(#rough)"/>'
    tick = (f'<path d="M{x + 3},{y - 7} l4,5 l8,-11" fill="none" stroke="{INK}" stroke-width="2.4" stroke-linecap="round" filter="url(#rough)"/>' if ticked else '')
    return box + tick


def button(x, y, w, text, fill=True):
    return (f'<rect x="{x}" y="{y}" width="{w}" height="40" rx="9" fill="{MUSTARD if fill else "none"}" stroke="{INK}" stroke-width="1.8" filter="url(#rough)"/>'
            + label(x + w / 2, y + 26, text, 17, 600, anchor='middle'))


# ---------- card 1: NCSC check gauge ----------
c1x, c1y, c1w, c1h = 40, 60, 318, 392
gcx, gcy, gr = c1x + c1w / 2, c1y + 222, 104
in_place, up_to = 0.386, 0.511
a_ip, a_up = 180 + 180 * in_place, 180 + 180 * up_to
tick0, tick1 = polar(gcx, gcy, gr + 20, a_ip), polar(gcx, gcy, gr - 20, a_ip)
card1 = '\n'.join([
    serif(c1x + 26, c1y + 52, 'NCSC cyber', 27, weight=600),
    serif(c1x + 26, c1y + 84, 'security check', 27, weight=600),
    stroke_arc(gcx, gcy, gr, 180, 360, '#efe2c2', 36, 'stroke-linecap="butt"'),
    stroke_arc(gcx, gcy, gr, a_ip, a_up, MUSTARD, 36, 'stroke-linecap="butt" mask="url(#hatchMask)"'),
    stroke_arc(gcx, gcy, gr, 180, a_ip, 'url(#mustard)', 36, 'stroke-linecap="butt" filter="url(#crayon)"'),
    f'<path d="{arc(gcx, gcy, gr + 18, 180, 360)}" fill="none" stroke="{INK}" stroke-width="2" opacity=".75" filter="url(#rough)"/>',
    f'<path d="{arc(gcx, gcy, gr - 18, 180, 360)}" fill="none" stroke="{INK}" stroke-width="2" opacity=".75" filter="url(#rough)"/>',
    f'<path d="M{tick0[0]:.1f},{tick0[1]:.1f} L{tick1[0]:.1f},{tick1[1]:.1f}" stroke="{INK}" stroke-width="4" stroke-linecap="round" filter="url(#rough)"/>',
    serif(gcx, gcy - 14, '38.6%', 46, 'middle'),
    label(gcx, gcy + 12, 'in place', 17, 600, '#4d3f2c', anchor='middle'),
    label(c1x + 26, c1y + 284, 'Up to 51.1% once', 18, 500, '#4d3f2c'),
    label(c1x + 26, c1y + 308, 'answers are confirmed.', 18, 500, '#4d3f2c'),
    button(c1x + 26, c1y + 330, 160, 'View results →'),
    # rosette doodle
    f'<circle cx="{c1x + 262}" cy="{c1y + 350}" r="20" fill="#f1dfae" stroke="{INK}" stroke-width="2" filter="url(#rough)"/>',
    f'<path d="M{c1x + 252},{c1y + 350} l7,7 l12,-14 M{c1x + 252},{c1y + 368} l-6,22 l10,-6 l6,10 l4,-22 M{c1x + 272},{c1y + 368} l6,22 l-10,-6" fill="none" stroke="{INK}" stroke-width="2" stroke-linecap="round" filter="url(#rough)"/>',
])
# ---------- card 2: checks status ----------
c2x, c2y, c2w, c2h = 368, 170, 312, 404
rcx, rcy = c2x + c2w / 2, c2y + 158
checks = [('NCSC check', True), ('Essential Eight', False), ('NZ Privacy', False), ('AU Privacy', False), ('AI use', False), ('IT review', False)]
rows = []
for i, (name, done) in enumerate(checks):
    x = c2x + 26 + (i // 3) * 146
    y = c2y + 262 + (i % 3) * 30
    rows.append(checkbox(x, y, done) + label(x + 26, y, name, 16, 600 if done else 500))
card2 = '\n'.join([
    serif(c2x + 26, c2y + 54, 'Cyber checks status', 25, weight=600),
    ring(rcx, rcy, 62, 20, [(1 / 6, 'url(#mustard)', 'filter="url(#crayon)"')]),
    serif(rcx, rcy + 8, '1 / 6', 32, 'middle'),
    label(rcx, rcy + 32, 'done', 15, 600, '#4d3f2c', anchor='middle'),
    *rows,
    button(c2x + 26, c2y + 346, 150, 'All checks →'),
])
# ---------- card 3: priority gaps ----------
c3x, c3y, c3w, c3h = 676, 300, 346, 420
gaps = ['Data recovery: restore tests', 'Use a password manager', 'Limit supplier access', 'Protect business email', 'Patching']
items = []
for i, name in enumerate(gaps):
    y = c3y + 112 + i * 58
    items.append(label(c3x + 28, y, f'{i + 1}.', 20, 600))
    items.append(f'<circle cx="{c3x + 60}" cy="{y - 7}" r="6" fill="{RED if i < 2 else "#b99a5c"}" filter="url(#crayon)"/>')
    items.append(label(c3x + 76, y, name, 19, 600 if i < 2 else 500))
    if i < len(gaps) - 1:
        items.append(pencil_line(c3x + 28, y + 24, c3x + c3w - 30, y + 24, '#b9a37a', 1.4, .6))
card3 = '\n'.join([
    serif(c3x + 28, c3y + 56, 'Priority gaps', 28, weight=600),
    *items,
    # pencil doodle
    f'<path d="M{c3x + 300},{c3y + 340} l-34,34 l-8,2 l2,-8 l34,-34 z" fill="#f1dfae" stroke="{INK}" stroke-width="2" filter="url(#rough)"/>',
])

svg = f'''<!doctype html><html><head><meta charset="utf-8"><style>
@font-face {{ font-family: Fraunces; src: url({FONT}); font-weight: 100 900; }}
html, body {{ margin: 0; background: transparent; }}
svg {{ display: block; }}
</style></head><body>
<svg xmlns="http://www.w3.org/2000/svg" width="{W * 2}" height="{H * 2}" viewBox="0 0 {W} {H}">
<defs>
  <pattern id="paper" patternUnits="userSpaceOnUse" width="418" height="418">
    <image href="{TEXTURE}" width="418" height="418"/>
  </pattern>
  <pattern id="hatch" patternUnits="userSpaceOnUse" width="9" height="9" patternTransform="rotate(40)">
    <rect width="9" height="9" fill="black"/>
    <rect width="4.2" height="9" fill="white"/>
  </pattern>
  <mask id="hatchMask" maskUnits="userSpaceOnUse" x="0" y="0" width="{W}" height="{H}">
    <rect width="{W}" height="{H}" fill="url(#hatch)"/>
  </mask>
  <filter id="rough" filterUnits="userSpaceOnUse" x="0" y="0" width="{W}" height="{H}">
    <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="4" result="n"/>
    <feDisplacementMap in="SourceGraphic" in2="n" scale="3.2" xChannelSelector="R" yChannelSelector="G"/>
  </filter>
  <filter id="crayon" filterUnits="userSpaceOnUse" x="0" y="0" width="{W}" height="{H}">
    <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="2" seed="7" result="wob"/>
    <feDisplacementMap in="SourceGraphic" in2="wob" scale="3" xChannelSelector="R" yChannelSelector="G" result="shape"/>
    <feTurbulence type="fractalNoise" baseFrequency="1.1 0.35" numOctaves="2" seed="11" result="grain"/>
    <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.0 1.95" result="grainAlpha"/>
    <feComposite in="shape" in2="grainAlpha" operator="in"/>
  </filter>
  <linearGradient id="mustard" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#c48d2a"/><stop offset="1" stop-color="#e2b552"/></linearGradient>
  <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="9"/></filter>
  <filter id="tape"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" seed="3" result="t"/>
    <feColorMatrix in="t" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -.6 1.05" result="ta"/>
    <feComposite in="SourceGraphic" in2="ta" operator="in"/></filter>
</defs>
{card(c2x, c2y, c2w, c2h, 3, CARD, card2)}
{card(c1x, c1y, c1w, c1h, -4, CARD, card1)}
{card(c3x, c3y, c3w, c3h, 5, CARD, card3)}
</svg></body></html>'''

open(sys.argv[1] if len(sys.argv) > 1 else 'overview.html', 'w').write(svg)
