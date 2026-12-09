"""生成底部导航「课本」图标（81×81，与现有 tabBar 图标尺寸一致）。

图形：合上的书 + 左侧书脊 + 右侧三条文字线。
用法：python tools/make-book-tabbar-icon.py
输出：english-listen-read/src/static/tabbar/book.png / book-active.png
"""
from pathlib import Path

from PIL import Image, ImageDraw

S = 4  # 超采样倍数，缩到 81px 时自带抗锯齿
SIZE = 81
GRAY = (138, 147, 166, 255)
ACCENT = (249, 115, 22, 255)
OUT = Path(__file__).resolve().parents[1] / "english-listen-read" / "src" / "static" / "tabbar"


def draw_icon(color) -> Image.Image:
    img = Image.new("RGBA", (SIZE * S, SIZE * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def px(v: float) -> float:
        return v * S

    # 书壳
    d.rounded_rectangle([px(9), px(10), px(72), px(71)], radius=px(9),
                        outline=color, width=round(px(5.5)))
    # 书脊
    d.line([px(25), px(13), px(25), px(68)], fill=color, width=round(px(4.5)))
    # 右侧文字线
    for y in (28, 41, 54):
        d.line([px(33), px(y), px(61), px(y)], fill=color, width=round(px(3.4)))

    return img.resize((SIZE, SIZE), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    draw_icon(GRAY).save(OUT / "book.png")
    draw_icon(ACCENT).save(OUT / "book-active.png")
    print("written:", OUT / "book.png", OUT / "book-active.png")


if __name__ == "__main__":
    main()
