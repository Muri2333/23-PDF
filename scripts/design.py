"""Regenerate the local 23-PDF icon and editable demonstration document."""

from pathlib import Path
from math import sqrt
from random import Random
import os

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

ASSETS = Path(__file__).resolve().parents[1] / "assets"
INK = "#102E3C"
TEAL = "#167367"
ORANGE = "#E95836"
MUTED = "#526B72"
RULE = "#BDCECB"
W, H = A4
LEFT = 42
RIGHT = W - LEFT


def icon():
    s = 4
    size = 256 * s
    mask = Image.new("L", (size, size))
    border = ImageDraw.Draw(mask)
    border.rounded_rectangle((25*s, 5*s, 231*s, 251*s), 27*s, 255)
    border.polygon([(151*s, 4*s), (232*s, 85*s), (232*s, 4*s)], 0)
    base = Image.new("RGBA", mask.size, "#A51C26")
    base.putalpha(mask)
    face = Image.linear_gradient("L").resize(mask.size)
    red = Image.new("RGBA", mask.size, "#DC2031")
    front = Image.composite(red, Image.new("RGBA", mask.size, "#FF6743"), face)
    border.rectangle((0, 0, size, size), 0)
    border.rounded_rectangle((34*s, 14*s, 222*s, 242*s), 19*s, 255)
    border.rectangle((140*s, 13*s, 223*s, 89*s), 0)
    base.paste(front, mask=mask)
    pen = ImageDraw.Draw(base)
    pen.rounded_rectangle((132*s, 12*s, 157*s, 94*s), 12*s, "#A51C26")
    pen.rectangle((140*s, 22*s, 157*s, 94*s), "#A51C26")
    pen.rectangle((156*s, 83*s, 222*s, 94*s), "#A51C26")
    pen.polygon([(142*s, 17*s), (211*s, 85*s), (152*s, 85*s), (142*s, 76*s)], "#FFD0B5")
    font = ImageFont.truetype(str(Path(os.environ["WINDIR"]) / "Fonts" / "segoeuib.ttf"), 127*s)
    x0, y0, x1, y1 = pen.textbbox((0, 0), "23", font=font)
    pen.text((128*s - (x0+x1)/2, 161*s - (y0+y1)/2), "23", "white", font)
    logo = base.resize((256, 256), Image.Resampling.LANCZOS)
    logo.save(ASSETS / "icon.png", optimize=True)
    logo.save(ASSETS / "icon.ico", sizes=[(n, n) for n in (16, 20, 24, 32, 40, 48, 64, 128, 256)])


def landscape():
    """Draw a print-quality illustration as one movable image object."""
    s = 3
    art = Image.new("RGB", (1000*s, 560*s))
    pen = ImageDraw.Draw(art)
    rng = Random(23)

    def polygon(color, *points):
        pen.polygon([round(v*s) for v in points], color)

    def box(color, x, y, w, h):
        pen.rectangle((round(x*s), round(y*s), round((x+w)*s), round((y+h)*s)), color)

    def line(color, width, *points):
        pen.line([round(v*s) for v in points], color, round(width*s))

    def disc(color, x, y, radius):
        pen.ellipse([(x-radius)*s, (y-radius)*s, (x+radius)*s, (y+radius)*s], color)

    def fir(color, x, y, height):
        w = height * 0.17
        box(color, x-0.06*w, y-height/2, 0.12*w, height/2)
        for i in range(4):
            half = (0.43 + 0.19*i)*w
            top = y - (1 - 0.18*i)*height
            polygon(color, x, top, x+half, top+0.37*height, x, top+0.32*height, x-half, top+0.37*height)

    # Early light over the snow line.
    box("#FFDC9C", 0, 0, 1000, 560)
    disc("#FFF5CF", 687, 109, 68)
    for x, y, w in [(25, 52, 137), (42, 58, 144), (750, 85, 282), (706, 91, 194),
                    (445, 125, 178), (485, 131, 66), (824, 43, 88)]:
        box("#FFEDBF", x, y, w, 2.5)
    for x, y, size in [(562, 62, 8), (539, 74, 5), (546, 49, 5)]:
        line("#42585C", 1.9, x-size, y, x, y+0.43*size, x+size, y-0.18*size)
    polygon("#F3AF72", 0, 183, 157, 88, 186, 112, 214, 87, 340, 178, 505, 147,
            554, 184, 609, 142, 640, 159, 705, 120, 755, 146, 871, 109,
            957, 123, 1000, 79, 1000, 360, 0, 360)
    polygon("#FBC48A", 538, 230, 594, 200, 648, 183, 705, 120, 698, 150,
            723, 139, 729, 166, 775, 220)
    polygon("#82ADAB", 0, 158, 100, 110, 180, 168, 222, 143, 242, 149,
            288, 110, 310, 112, 353, 65, 368, 69, 398, 32, 448, 99,
            478, 108, 523, 167, 546, 172, 608, 216, 674, 193, 726, 221,
            805, 189, 1000, 223, 1000, 363, 0, 363)
    polygon("#417581", 398, 32, 374, 106, 356, 124, 363, 131,
            341, 165, 301, 185, 248, 259, 25, 316, 110, 197, 222, 143,
            242, 149, 288, 110, 310, 112, 353, 65, 368, 69)
    polygon("#E1E6CE", 398, 32, 448, 99, 478, 108, 523, 167, 479, 141,
            450, 138, 443, 122, 424, 113, 408, 83, 422, 148, 405, 130, 400, 105,
            387, 87, 376, 125, 355, 149, 371, 112, 379, 103)
    polygon("#FFF4D3", 398, 32, 448, 99, 478, 108, 510, 154, 473, 123, 449, 114,
            428, 91, 413, 80, 414, 100, 407, 95, 397, 62, 383, 79, 385, 66,
            369, 88, 354, 80, 344, 98, 322, 118, 321, 129, 306, 127, 277, 155,
            292, 126, 260, 145, 288, 110, 310, 112, 353, 65, 368, 69)
    polygon("#D5E3D3", 239, 228, 303, 171, 314, 145, 343, 110, 327, 144,
            301, 183, 291, 185)
    polygon("#558989", 513, 303, 669, 216, 722, 207, 772, 165, 792, 165,
            856, 99, 869, 115, 917, 72, 1000, 128, 1000, 370, 521, 370)
    polygon("#FFE2AD", 710, 223, 772, 165, 792, 165, 856, 99, 833, 151,
            809, 163, 802, 187, 778, 183)
    polygon("#3C7181", 671, 303, 791, 250, 825, 215, 881, 173, 917, 72,
            962, 110, 1000, 117, 1000, 336)
    polygon("#275566", 0, 97, 65, 157, 113, 178, 150, 216, 189, 229,
            226, 249, 293, 230, 318, 235, 392, 201, 428, 200, 479, 237,
            560, 265, 624, 299, 696, 333, 709, 366, 0, 390)
    polygon("#417F7A", 164, 327, 261, 300, 342, 265, 419, 249, 458, 258, 485, 254,
            560, 265, 624, 299, 731, 349, 646, 381, 170, 378)
    polygon("#16465B", 502, 364, 607, 332, 717, 273, 746, 264, 829, 267,
            891, 210, 953, 193, 1000, 166, 1000, 388, 502, 388)

    # The far shore and its reflection.
    box("#59AFA4", 0, 366, 1000, 194)
    polygon("#348886", 0, 366, 480, 366, 243, 405, 101, 418, 0, 445)
    polygon("#39958C", 529, 366, 1000, 366, 1000, 483, 860, 452, 811, 414)
    polygon("#20636D", 1000, 252, 916, 289, 831, 298, 775, 329, 663, 354,
            607, 366, 1000, 366)
    for x in range(630, 1001, 5):
        y = 367 - (x-610)*0.15
        fir("#154D56", x, y, rng.uniform(8, 30))
    polygon("#F6AE62", 597, 366, 762, 337, 831, 343, 959, 322, 1000, 326, 1000, 366)
    for x, y, w in [(687, 354, 18), (714, 353, 19), (745, 352, 26), (808, 348, 24),
                    (850, 346, 16), (879, 341, 21), (922, 340, 20), (947, 335, 17)]:
        box("#FFF0C3", x, y-11, w, 11)
        polygon("#CC4A2F", x-3, y-11, x+4, y-19, x+w-4, y-19, x+w+3, y-11)
        box(INK, x+4, y-8, 3, 6)
        box(INK, x+w-6, y-8, 3, 6)
    box("#FFEFBE", 780, 312, 14, 36)
    polygon("#E05234", 778, 312, 787, 280, 796, 312)
    box(INK, 785, 318, 4, 7)
    for x in range(735, 1001, 7):
        fir("#133D47", x, 367, rng.uniform(11, 21 if x < 915 else 77))
    for i in range(115):
        x, y = rng.randint(235, 999), rng.randint(366, 559)
        box("#92C7AA" if i % 2 else "#307A7B", x, y, rng.randint(11, 81), 1.6)
    for i in range(20):
        box("#FFE5A2", rng.uniform(532, 709), 368 + i*4, rng.randint(11, 95), 1.5)
    polygon(INK, 550, 457, 613, 457, 603, 465, 562, 465)
    line(INK, 1.8, 580, 393, 580, 457)
    polygon("#FFF4CD", 584, 399, 584, 451, 611, 451)
    polygon("#E8542A", 576, 410, 551, 451, 576, 451)
    for i, w in enumerate((47, 30, 40, 19, 23, 16)):
        box("#FFF2C6" if i % 2 else "#307D76", 580-w/2, 470 + 5*i, w, 2)

    # Railway viaduct with rounded openings.
    polygon("#163F46", 0, 201, 115, 258, 198, 313, 269, 351, 383, 375, 0, 400)
    for x in range(0, 316, 5):
        fir("#113A41", x, 386, (343-x)*rng.uniform(0.26, 0.54))
    for x in range(0, 321, 80):
        for dx in range(80):
            y = 470 - sqrt(max(0, 32**2 - (dx-40)**2)) if 8 <= dx <= 72 else 570
            box("#DAB681", x+dx, 409, 1, y-409)
        box("#A75B3C", x+2, 414, 6, 155)
    box("#132D39", 0, 406, 401, 8)
    for x in range(-10, 328, 87):
        pen.rounded_rectangle(((x*s), 383*s, (x+85)*s, 405*s), 4*s, "#DF492D")
        box("#FFF3CC", x, 393, 85, 4)
        for j in range(7):
            box(INK, x+5+j*11, 388, 8, 8)
    for x, y, w in [(0, 408, 140), (136, 421, 68), (361, 420, 45), (399, 415, 43),
                    (410, 423, 34), (951, 445, 80)]:
        disc("#124954", x, y, w//2)
    polygon("#123C48", 0, 417, 210, 480, 258, 513, 312, 494, 339, 465, 356, 416,
            403, 404, 446, 434, 496, 453, 612, 522, 675, 560, 0, 560)
    for x in range(351, 490, 6):
        fir("#123C48", x, 432+max(0, x-410)*0.35, rng.uniform(18, 86))
    for x in range(433, 579, 6):
        fir("#123C48", x, 432+(x-410)*0.50, rng.uniform(11, 29))
    for x in range(0, 533, 7):
        fir(INK, x, 594, max(0, (408-x)*0.82, (241-abs(x-415))*0.40)*rng.uniform(0.69, 1.06))
    polygon(INK, 668, 560, 779, 533, 903, 474, 1000, 420, 1000, 560)
    for x in range(735, 1011, 10):
        fir(INK, x, 565, (x-714)*rng.uniform(0.56, 0.96))
    return art.resize((2000, 1120), Image.Resampling.LANCZOS)


def text(c, x, y, words, font="Helvetica", size=10, color=INK, *, right=False):
    c.setFont(font, size)
    c.setFillColor(HexColor(color))
    draw = c.drawRightString if right else c.drawString
    draw(x, H-y, words)


def line(c, x1, y1, x2, y2, color=RULE, width=0.6):
    c.setLineWidth(width)
    c.setStrokeColor(HexColor(color))
    c.line(x1, H-y1, x2, H-y2)


def frame(c, number, title, subtitle):
    c.setLineCap(1)
    line(c, 43, 45, 51, 31, TEAL, 2.7)
    line(c, 51, 31, 59, 45, TEAL, 2.7)
    line(c, 56, 40, 60, 34, TEAL, 2.7)
    line(c, 60, 34, 66.5, 45, TEAL, 2.7)
    line(c, 43, 45, 66.5, 45, TEAL, 2.7)
    c.setFillColor(HexColor(ORANGE))
    c.circle(65.5, H-30, 3.3, stroke=0, fill=1)
    text(c, 77, 44, "FIELD NOTES", "Helvetica-Bold", 14)
    text(c, RIGHT, 43, "SWITZERLAND    /    SUMMER EDITION", "Helvetica-Bold", 9, TEAL, right=True)
    line(c, LEFT, 61, RIGHT, 61)
    text(c, LEFT-2, 133, title, "Helvetica-Bold", 60)
    text(c, LEFT, 169, subtitle, "Times-Italic", 21, TEAL)
    line(c, LEFT, 783, RIGHT, 783)
    text(c, LEFT, 806, "LAKE BRIENZ", "Helvetica-Bold", 9, TEAL)
    text(c, LEFT+83, 806, "Bernese Oberland", "Helvetica", 9.5, MUTED)
    text(c, RIGHT, 806, f"{number:02d}    /    02", "Helvetica-Bold", 10.5, right=True)


def first_page(c):
    frame(c, 1, "Above the lake", "A slow morning on the shores of Lake Brienz.")
    height = (RIGHT-LEFT)*0.56
    c.drawImage(ImageReader(landscape()), LEFT, H-197-height, RIGHT-LEFT, height)
    text(c, LEFT, 503, "01", "Helvetica-Bold", 10, ORANGE)
    text(c, LEFT+24, 503, "A red train traces the waterline on the north shore.", "Helvetica", 10, MUTED)
    text(c, LEFT, 562, "The first train of the day", "Times-Bold", 31)
    columns = [
        [
            "We heard the train before we saw it. A",
            "single note came across the water, then",
            "four red carriages slid out of the trees.",
            "For a few seconds we could see the tops",
            "of the windows reflected in the lake.",
            "",
            "Our coffee had gone cold. We had been",
            "sitting on the pier since six, waiting for",
            "the sun to reach the opposite shore.",
        ],
        [
            "By seven, the church roof caught the",
            "light. A woman in a blue sweater came",
            "down to untie her boat. She waved at us",
            "and pushed off with one foot.",
            "",
            "We folded the map, packed the cups",
            "and followed the tracks west. The next",
            "train was an hour away. There was time",
            "to find the bridge on foot.",
        ],
    ]
    for i, column in enumerate(columns):
        for j, words in enumerate(column):
            if words:
                text(c, LEFT+i*267, 599+j*18.7, words, "Times-Roman", 14.2)
    c.showPage()


def second_page(c):
    frame(c, 2, "Along the shore", "Three stops between the pier and the old railway bridge.")
    stops = [
        ("06.00", "The pier", [
            "The boards were still damp. We left our shoes at the steps",
            "and sat with our feet above the water. Under the pier, a",
            "school of silver fish turned all at once.",
        ]),
        ("07.15", "The bakery", [
            "The baker wrapped a loaf in brown paper and drew a tiny",
            "map on the back. At the fountain, she said, take the path",
            "beside the stone wall. It runs closer to the lake.",
        ]),
        ("07.50", "The railway bridge", [
            "From below, the arches framed six different views of the",
            "same lake. We split the bread on a bench and watched for",
            "the red carriages. This time we knew where to look.",
        ]),
    ]
    for i, (time, title, lines) in enumerate(stops):
        y = 212 + i*148
        line(c, LEFT, y, RIGHT, y)
        text(c, LEFT, y+38, time, "Helvetica-Bold", 21, TEAL)
        text(c, 164, y+38, title, "Times-Bold", 25)
        for j, words in enumerate(lines):
            text(c, 164, y+69+19*j, words, "Times-Roman", 14)
    # Independent vector paths exercise preservation of non-image graphics.
    c.setFillColor(HexColor("#E5F1EB"))
    c.rect(LEFT, H-749, RIGHT-LEFT, 89, stroke=0, fill=1)
    # Three small wayfinding symbols: a boat, a loaf and an arch.
    x, mid, end = 91, W/2, W-91
    line(c, x-13, 691, x+13, 691, TEAL, 1.6)
    line(c, x-13, 691, x-9, 696, TEAL, 1.6)
    line(c, x+13, 691, x+9, 696, TEAL, 1.6)
    line(c, x-9, 696, x+9, 696, TEAL, 1.6)
    line(c, x, 691, x, 673, TEAL, 1.6)
    line(c, x, 674, x+9, 687, TEAL, 1.6)
    line(c, x+9, 687, x, 687, TEAL, 1.6)
    c.roundRect(mid-15, H-695, 30, 15, 7.5, stroke=1, fill=0)
    for dx in (-9, -2, 5):
        line(c, mid+dx, 681, mid+dx+4, 686, TEAL, 1.6)
    line(c, end-16, 680, end+16, 680, TEAL, 1.6)
    line(c, end-13, 680, end-13, 696, TEAL, 1.6)
    line(c, end+13, 680, end+13, 696, TEAL, 1.6)
    c.arc(end-13, H-703, end+13, H-685, 0, 180)
    line(c, x, 710, end, 710, TEAL, 1.5)
    for x, label in [(x, "Pier"), (mid, "Bakery"), (end, "Bridge")]:
        c.setFillColor(HexColor(ORANGE))
        c.circle(x, H-710, 4.5, stroke=0, fill=1)
        text(c, x-c.stringWidth(label, "Helvetica-Bold", 11)/2, 735, label, "Helvetica-Bold", 11, TEAL)
    c.showPage()


def example():
    c = Canvas(str(ASSETS / "example.pdf"), pagesize=A4, invariant=True, pageCompression=1)
    c.setTitle("Above the lake")
    c.setAuthor("23-PDF")
    c.setSubject("Field Notes | Switzerland")
    first_page(c)
    second_page(c)
    c.save()


if __name__ == "__main__":
    ASSETS.mkdir(exist_ok=True)
    icon()
    example()
