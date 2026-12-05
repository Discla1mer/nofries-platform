"""Draws the homepage dashboard picture (images/home/overview.webp) as paper cards.

Figures match the fictional demo business. To redraw:
  python3 scripts/art/draw-home-overview.py /tmp/overview.html
  node scripts/art/render-html.js /tmp/overview.html /tmp/overview.png 2200 1260
then crop the transparent margin (about 40,28,2167,1190) and save as a 1320x721 WebP.
"""
import math, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
TEXTURE = 'file://' + os.path.join(ROOT, 'images', 'paper-texture.webp')
FONT = 'file://' + os.path.join(ROOT, 'assets', 'fonts', 'fraunces-latin-opsz-normal.woff2')

W, H = 1100, 630
INK = '#3b2a17'        # pencil brown-black
BROWN = '#6b4a14'      # "yes / in place"
MUSTARD = '#d2a447'    # "partial"
RED = '#8a2b21'        # "no"
GREY = '#b9ab95'       # "to confirm"
TRACK = '#e6dccb'
CARD = '#f4eee2'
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
  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="url(#paper)" opacity=".55" style="mix-blend-mode:multiply"/>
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


# ---------- card 1: reported implementation ----------
c1x, c1y, c1w, c1h = 34, 58, 318, 430
gcx, gcy, gr = c1x + c1w / 2, c1y + 210, 108
in_place, up_to = 0.386, 0.511
a_ip = 180 + 180 * in_place
a_up = 180 + 180 * up_to
needle = polar(gcx, gcy, gr - 22, a_ip)
card1 = '\n'.join([
    label(c1x + 26, c1y + 50, 'Reported implementation', 22, 600),
    stroke_arc(gcx, gcy, gr, 180, 360, '#f3e8cc', 34),
    stroke_arc(gcx, gcy, gr, a_ip, a_up, BROWN, 34, 'opacity=".9" mask="url(#hatchMask)"'),
    stroke_arc(gcx, gcy, gr, 180, a_ip, BROWN, 34, 'filter="url(#crayon)"'),
    f'<path d="{arc(gcx, gcy, gr + 17, 180, 360)}" fill="none" stroke="{INK}" stroke-width="2" opacity=".75" filter="url(#rough)"/>',
    f'<path d="{arc(gcx, gcy, gr - 17, 180, 360)}" fill="none" stroke="{INK}" stroke-width="2" opacity=".75" filter="url(#rough)"/>',
    f'<path d="M{gcx},{gcy} L{needle[0]:.1f},{needle[1]:.1f}" stroke="{INK}" stroke-width="5" stroke-linecap="round" filter="url(#rough)"/>',
    f'<circle cx="{gcx}" cy="{gcy}" r="10" fill="{INK}" filter="url(#rough)"/>',
    serif(c1x + 26, c1y + 290, '38.6%', 58),
    label(c1x + 28, c1y + 324, 'in place today', 24, 600),
    label(c1x + 28, c1y + 360, 'Up to 51.1% once', 20, 500, '#4d3f2c'),
    label(c1x + 28, c1y + 386, 'answers are confirmed.', 20, 500, '#4d3f2c'),
])
# ---------- card 2: answers ----------
c2x, c2y, c2w, c2h = 372, 78, 300, 408
dcx, dcy, dr = c2x + 150, c2y + 160, 74
counts = [(2, BROWN, 'Yes'), (6, MUSTARD, 'Partial'), (6, RED, 'No'), (2, GREY, 'To confirm')]
segments = [(n / 16, col, 'filter="url(#crayon)"') for n, col, _ in counts]
legend = []
for i, (n, col, name) in enumerate(counts):
    lx = c2x + 26 + (i % 2) * 112
    ly = c2y + 284 + (i // 2) * 34
    legend.append(f'<rect x="{lx}" y="{ly - 15}" width="18" height="18" rx="3" fill="{col}" filter="url(#crayon)"/>')
    legend.append(label(lx + 26, ly, f'{name} {n}', 19, 600))
card2 = '\n'.join([
    label(c2x + 26, c2y + 50, 'Questions answered', 22, 600),
    ring(dcx, dcy, dr, 30, segments),
    serif(dcx, dcy + 6, '14', 46, 'middle'),
    label(dcx, dcy + 34, 'of 16', 17, 600, '#4d3f2c', anchor='middle'),
    *legend,
    serif(c2x + 26, c2y + 384, '87.5%', 34),
    label(c2x + 140, c2y + 382, 'answered', 22, 600),
])
# ---------- card 3: NCSC functions ----------
c3x, c3y, c3w, c3h = 692, 36, 376, 540
funcs = [('Govern', .33, 0, '33%'), ('Identify', 0, 0, '0%'), ('Protect', .40, .21, '40–61'),
         ('Detect', 0, 0, '0%'), ('Respond', .54, 0, '54%')]
rings = []
for i, (name, done, tbc, txt) in enumerate(funcs):
    col = i % 2 if i < 4 else 0
    row = i // 2
    rx = c3x + 100 + col * 176 if i < 4 else c3x + c3w / 2
    ry = c3y + 160 + row * 146
    segs = [(done, BROWN, 'filter="url(#crayon)"'), (tbc, MUSTARD, 'mask="url(#hatchMask)"')]
    rings.append(ring(rx, ry, 38, 16, segs))
    rings.append(label(rx, ry + 7, txt, 19 if len(txt) < 4 else 16, 700, anchor='middle'))
    rings.append(label(rx, ry + 78, name, 21, 600, anchor='middle'))
card3 = '\n'.join([
    label(c3x + 26, c3y + 52, 'By NCSC function', 22, 600),
    label(c3x + 26, c3y + 80, 'Solid: in place. Hatched: to confirm.', 17, 500, '#4d3f2c'),
    *rings,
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
  <filter id="shadow" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="9"/></filter>
  <filter id="tape"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" seed="3" result="t"/>
    <feColorMatrix in="t" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -.6 1.05" result="ta"/>
    <feComposite in="SourceGraphic" in2="ta" operator="in"/></filter>
</defs>
{card(c3x, c3y, c3w, c3h, 1.6, CARD, card3)}
{card(c2x, c2y, c2w, c2h, -1.2, CARD, card2)}
{card(c1x, c1y, c1w, c1h, -2.4, KRAFT, card1)}
</svg></body></html>'''

open(sys.argv[1] if len(sys.argv) > 1 else 'overview.html', 'w').write(svg)
