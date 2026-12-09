"""Draw the Quizki icon (packaging/icon.png + icon.ico). Run before building."""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
S = 1024

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
# blue -> purple diagonal gradient, rounded square
grad = Image.new("RGBA", (S, S))
px = grad.load()
for y in range(S):
    for x in range(S):
        t = (x + y) / (2 * S)
        px[x, y] = (int(66 + (122 - 66) * t), int(85 + (92 - 85) * t), 255, 255)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle((40, 40, S - 40, S - 40), radius=220, fill=255)
img.paste(grad, (0, 0), mask)

d = ImageDraw.Draw(img)
# a flashcard with a flame-orange "streak" dot
d.rounded_rectangle((230, 300, 794, 724), radius=60, fill=(255, 255, 255, 255))
try:
    font = ImageFont.truetype("arialbd.ttf", 330)
except OSError:
    font = ImageFont.load_default(330)
d.text((512, 520), "Q", font=font, fill=(66, 85, 255, 255), anchor="mm")
d.ellipse((690, 200, 870, 380), fill=(255, 140, 40, 255), outline=(255, 255, 255, 255), width=24)

img.save(HERE / "icon.png")
img.save(HERE / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

# web version: square, edge-to-edge icons (phones round the corners themselves)
web = HERE.parent / "web" / "icons"
web.mkdir(parents=True, exist_ok=True)
sq = grad.copy()
ds = ImageDraw.Draw(sq)
ds.rounded_rectangle((230, 300, 794, 724), radius=60, fill=(255, 255, 255, 255))
ds.text((512, 520), "Q", font=font, fill=(66, 85, 255, 255), anchor="mm")
ds.ellipse((690, 200, 870, 380), fill=(255, 140, 40, 255), outline=(255, 255, 255, 255), width=24)
sq = sq.convert("RGB")
for size, name in [(192, "icon-192.png"), (512, "icon-512.png"), (180, "apple-touch-icon.png")]:
    sq.resize((size, size), Image.LANCZOS).save(web / name)
img.resize((64, 64), Image.LANCZOS).save(web / "favicon.png")
print("icons written")
