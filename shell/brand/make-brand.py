#!/usr/bin/env python3
"""S&R Lab 문서실 브랜드 자산 — 로고 이미지에서 앱 아이콘·파비콘을 만든다.

원본: attachments/2026-11-27/5917-8e7787ac116943829272fa82956f16b8.jpg (S&R Lab 원형 엠블럼)
색: 딥 슬레이트 틸 #182C2E · 웜 아이보리 #F4F3EE

    python3 shell/brand/make-brand.py
"""
import pathlib

from PIL import Image, ImageDraw, ImageFilter

HERE = pathlib.Path(__file__).resolve().parent
APP = HERE.parent.parent
SRC = APP.parent.parent / 'attachments' / '2026-11-27' / '5917-8e7787ac116943829272fa82956f16b8.jpg'
INK = (24, 44, 46)        # #182C2E
IVORY = (244, 243, 238)   # #F4F3EE


def ink_layer(size: int) -> Image.Image:
    """원본(흰 바탕 선화)을 size 사각형의 투명 배경 잉크로 만든다."""
    src = Image.open(SRC).convert('L')
    # 원형 엠블럼만 남긴다 — 원 밖의 ® 표시는 원형 마스크로 잘라 낸다.
    box = (4, 2, 152, 150)  # 중심 (78, 76) 반지름 74의 정사각형 — 원 테두리에 여백
    crop = src.crop(box).resize((size, size), Image.LANCZOS).filter(ImageFilter.SMOOTH)
    alpha = Image.new('L', (size, size))
    src_px = crop.load()
    out_px = alpha.load()
    for y in range(size):
        for x in range(size):
            v = src_px[x, y]
            # 205(종이) → 0, 90(잉크) → 255 — 종이의 회색 얼룩은 투명하게 둔다
            a = int(max(0, min(255, (205 - v) * 255 / (205 - 90))))
            if a > 0:
                cx = size / 2.0
                rr = size / 2.0 - 2
                if (x + 0.5 - cx) ** 2 + (y + 0.5 - cx) ** 2 > rr * rr:
                    a = 0
            out_px[x, y] = a
    layer = Image.new('RGBA', (size, size), INK + (0,))
    layer.putalpha(alpha)
    return layer


def rounded(size: int, radius_ratio: float = 0.22) -> Image.Image:
    base = Image.new('RGBA', (size, size), IVORY + (255,))
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, size - 1, size - 1], radius=int(size * radius_ratio), fill=255
    )
    out = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    out.paste(base, (0, 0), mask)
    return out


def icon(size: int, logo_ratio: float = 0.78, maskable: bool = False) -> Image.Image:
    card = rounded(size, 0.5 if maskable else 0.22)
    if maskable:
        card = Image.new('RGBA', (size, size), IVORY + (255,))
    inner = int(size * logo_ratio)
    logo = ink_layer(inner)
    card.alpha_composite(logo, ((size - inner) // 2, (size - inner) // 2))
    return card


def main() -> None:
    (HERE / 'logo.png').write_bytes(b'')
    ink_layer(512).save(HERE / 'logo.png')
    ink_layer(96).save(HERE / 'logo-96.png')
    for size in (192, 256, 512):
        icon(size).save(HERE / f'icon-{size}.png')
    icon(512, logo_ratio=0.62, maskable=True).save(HERE / 'icon-maskable-512.png')
    icon(180, logo_ratio=0.74).save(HERE / 'icon-180.png')
    icon(32).save(HERE / 'favicon-32.png')
    icon(48).save(HERE / 'favicon-48.png')
    # .ico (여러 크기)
    icon(48).save(HERE / 'favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)])
    print('brand assets written to', HERE)


if __name__ == '__main__':
    main()
