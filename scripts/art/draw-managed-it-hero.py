"""Draws the Managed IT hero picture (images/managed-it/hero.webp) as paper cards.

Same paper style as the homepage picture (scripts/art/draw-home-overview.py):
taped cards, pencil outlines, crayon fills, Fraunces numerals. The story is the
page's promise: the IT jobs move off your list onto ours, while a global SOC
watches your computers 24x7. To redraw:
  python3 scripts/art/draw-managed-it-hero.py /tmp/mit.html
  node scripts/art/render-html.js /tmp/mit.html /tmp/mit.png 2200 1300
then crop to (10, 30, 2200, 1210) and save as a 1320x711 WebP (quality 82).
"""
import math, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
TEXTURE = 'file://' + os.path.join(ROOT, 'images', 'paper-texture.webp')
FONT = 'file://' + os.path.join(ROOT, 'assets', 'fonts', 'fraunces-latin-opsz-normal.woff2')
FONT_ITALIC = 'file://' + os.path.join(ROOT, 'assets', 'fonts', 'fraunces-latin-opsz-italic.woff2')

W, H = 1100, 650
INK = '#3b2a17'
BROWN = '#6b4a14'
MUSTARD = '#d2a447'
RED = '#8a2b21'
SOFT = '#4d3f2c'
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


def card(x, y, w, h, rot, fill, body):
    cx, cy = x + w / 2, y + h / 2
    tape = (f'<rect x="{cx - 46}" y="{y - 16}" width="92" height="30" fill="#efe3c4" opacity=".82" '
            f'transform="rotate({-rot * 2 + 3} {cx} {y})" filter="url(#tape)"/>')
    return f'''
<g transform="rotate({rot} {cx} {cy})">
  <rect x="{x + 4}" y="{y + 9}" width="{w}" height="{h}" rx="6" fill="#3a2a12" opacity=".16" filter="url(#shadow)"/>
  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="{fill}"/>
  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="url(#paper)" opacity=".55" style="mix-blend-mode:multiply"/>
  <rect x="{x + 1.5}" y="{y + 1.5}" width="{w - 3}" height="{h - 3}" rx="6" fill="none" stroke="{INK}" stroke-width="2.2" opacity=".8" filter="url(#rough)"/>
  {body}
  {tape}
</g>'''


def label(x, y, text, size=19, weight=600, colour=INK, family='Inter', anchor='start', extra=''):
    return (f'<text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" '
            f'fill="{colour}" text-anchor="{anchor}" {extra}>{text}</text>')


def serif(x, y, text, size, anchor='start', colour=INK, weight=700, italic=False):
    fam = 'FrauncesItalic' if italic else 'Fraunces'
    return label(x, y, text, size, weight, colour, fam, anchor, 'font-variation-settings="\'opsz\' 72"')


def pencil(d, colour=INK, width=2.2, opacity=.8, filt='rough'):
    return (f'<path d="{d}" fill="none" stroke="{colour}" stroke-width="{width}" stroke-linecap="round" '
            f'stroke-linejoin="round" opacity="{opacity}" filter="url(#{filt})"/>')


def box(x, y, ticked=False, colour=BROWN):
    out = [f'<rect x="{x}" y="{y}" width="24" height="24" rx="3" fill="none" stroke="{INK}" stroke-width="2.2" opacity=".85" filter="url(#rough)"/>']
    if ticked:
        out.append(pencil(f'M{x + 4},{y + 12} L{x + 10},{y + 20} L{x + 27},{y - 4}', colour, 4.5, .95, 'crayon'))
    return '\n'.join(out)


# ---------- card 1: your list (things you keep) ----------
c1x, c1y, c1w, c1h = 30, 86, 330, 470
keep = ['Call back the new client', 'Send this week’s quotes', 'Plan the next quarter']
hand = ['Fix the slow laptop', 'Update Windows', 'Check the backups']
rows = []
for i, item in enumerate(keep):
    y = c1y + 108 + i * 52
    rows.append(box(c1x + 26, y - 19))
    rows.append(label(c1x + 64, y, item, 19, 600))
pencil_div = pencil(f'M{c1x + 26},{c1y + 268} C{c1x + 120},{c1y + 262} {c1x + 220},{c1y + 272} {c1x + c1w - 26},{c1y + 266}', INK, 1.6, .5)
for i, item in enumerate(hand):
    y = c1y + 318 + i * 46
    rows.append(label(c1x + 30, y, item, 18, 500, SOFT))
    tw = 8.9 * len(item)
    rows.append(pencil(f'M{c1x + 26},{y - 6} L{c1x + 34 + tw},{y - 8}', RED, 3.6, .9, 'crayon'))
card1 = '\n'.join([
    label(c1x + 26, c1y + 52, 'Your list this week', 22, 600),
    *rows,
    pencil_div,
    serif(c1x + c1w - 28, c1y + c1h - 22, 'handed to No Fries →', 21, 'end', RED, 600, True),
])

# ---------- card 2: our list (done for you) ----------
c2x, c2y, c2w, c2h = 378, 40, 330, 400
done = ['Patches applied', 'Backups checked', 'Laptop fixed remotely', 'Support ticket answered']
rows2 = []
for i, item in enumerate(done):
    y = c2y + 130 + i * 56
    rows2.append(box(c2x + 26, y - 19, True))
    rows2.append(label(c2x + 66, y, item, 20, 600))
card2 = '\n'.join([
    label(c2x + 26, c2y + 52, 'Looked after by No Fries', 22, 600),
    label(c2x + 26, c2y + 80, 'Your computers, kept running.', 17, 500, SOFT),
    *rows2,
    pencil(f'M{c2x + 26},{c2y + 352} C{c2x + 120},{c2y + 346} {c2x + 220},{c2y + 356} {c2x + c2w - 26},{c2y + 350}', INK, 1.6, .5),
    label(c2x + 26, c2y + 382, 'Monthly report of the work done.', 16, 500, SOFT),
])

# ---------- card 3: 24x7 MDR through a global SOC ----------
c3x, c3y, c3w, c3h = 726, 70, 344, 500
gcx, gcy, gr = c3x + c3w / 2, c3y + 222, 96
ticks = []
for h in range(24):
    a = -90 + h * 15
    r0 = gr + 20 if h % 6 == 0 else gr + 22
    r1 = gr + 34 if h % 6 == 0 else gr + 28
    x0, y0 = polar(gcx, gcy, r0, a)
    x1, y1 = polar(gcx, gcy, r1, a)
    ticks.append(pencil(f'M{x0:.1f},{y0:.1f} L{x1:.1f},{y1:.1f}', INK, 2.4 if h % 6 == 0 else 1.6, .75))
hour_labels = [label(*polar(gcx, gcy + 5, gr + 46, -90 + h * 15), str(h if h else 24), 14, 700, SOFT, anchor='middle') for h in (0, 6, 12, 18)]
# globe: circle, equator, two meridians, drawn in pencil inside the ring
globe = [
    f'<circle cx="{gcx}" cy="{gcy}" r="{gr - 24}" fill="{KRAFT}" opacity=".7" filter="url(#crayon)"/>',
    pencil(arc(gcx, gcy, gr - 24, 0, 359.9), INK, 2, .75),
    f'<ellipse cx="{gcx}" cy="{gcy}" rx="{(gr - 24) * .45}" ry="{gr - 24}" fill="none" stroke="{INK}" stroke-width="1.6" opacity=".5" filter="url(#rough)"/>',
    pencil(f'M{gcx - gr + 26},{gcy} L{gcx + gr - 26},{gcy}', INK, 1.6, .5),
    pencil(f'M{gcx - (gr - 24) * .86},{gcy - (gr - 24) * .5} L{gcx + (gr - 24) * .86},{gcy - (gr - 24) * .5}', INK, 1.4, .4),
    pencil(f'M{gcx - (gr - 24) * .86},{gcy + (gr - 24) * .5} L{gcx + (gr - 24) * .86},{gcy + (gr - 24) * .5}', INK, 1.4, .4),
]
card3 = '\n'.join([
    label(c3x + 26, c3y + 52, 'Watched day and night', 22, 600),
    f'<circle cx="{gcx}" cy="{gcy}" r="{gr}" fill="none" stroke="{TRACK}" stroke-width="22"/>',
    f'<path d="{arc(gcx, gcy, gr, -90, 269.9)}" fill="none" stroke="{BROWN}" stroke-width="22" filter="url(#crayon)"/>',
    pencil(arc(gcx, gcy, gr + 11, 0, 359.9), INK, 2, .75),
    *ticks,
    *hour_labels,
    *globe,
    f'<rect x="{gcx - 70}" y="{gcy - 34}" width="140" height="64" rx="10" fill="{CARD}" opacity=".92"/>',
    serif(gcx, gcy + 20, '24x7', 54, 'middle'),
    label(c3x + 26, c3y + 412, 'Managed detection and response', 18, 700),
    label(c3x + 26, c3y + 440, 'through a global security', 18, 500, SOFT),
    label(c3x + 26, c3y + 464, 'operations centre (SOC).', 18, 500, SOFT),
])

svg = f'''<!doctype html><html><head><meta charset="utf-8"><style>
@font-face {{ font-family: Fraunces; src: url({FONT}); font-weight: 100 900; }}
@font-face {{ font-family: FrauncesItalic; src: url({FONT_ITALIC}); font-weight: 100 900; font-style: normal; }}
html, body {{ margin: 0; background: transparent; }}
svg {{ display: block; }}
</style></head><body>
<svg xmlns="http://www.w3.org/2000/svg" width="{W * 2}" height="{H * 2}" viewBox="0 0 {W} {H}">
<defs>
  <pattern id="paper" patternUnits="userSpaceOnUse" width="418" height="418">
    <image href="{TEXTURE}" width="418" height="418"/>
  </pattern>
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
{card(c3x, c3y, c3w, c3h, 1.8, CARD, card3)}
{card(c2x, c2y, c2w, c2h, -1.0, KRAFT, card2)}
{card(c1x, c1y, c1w, c1h, -2.2, CARD, card1)}
</svg></body></html>'''

open(sys.argv[1] if len(sys.argv) > 1 else 'managed-it-hero.html', 'w').write(svg)
