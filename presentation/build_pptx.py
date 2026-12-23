#!/usr/bin/env python3
"""
RepoScope Native PowerPoint Generator (16:9, GitHub Primer Dark + Unslop)
Generates: presentation/RepoScope-Presentation.pptx
"""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path

import qrcode
from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Inches, Pt

# ---------------------------------------------------------------------------
# Paths & Constants
# ---------------------------------------------------------------------------
ROOT_DIR = Path(__file__).resolve().parent.parent
PRESENTATION_DIR = Path(__file__).resolve().parent
BRAND_SVG = ROOT_DIR / "public" / "brand.svg"
OUTPUT_PPTX = PRESENTATION_DIR / "RepoScope-Presentation.pptx"

GITHUB_REPO_URL = "https://github.com/petrucco15-sudo/reposcope-web-render"

SLIDE_W = 13.333
SLIDE_H = 7.5
TOTAL_SLIDES = 10

MARGIN_X = 0.60
CONTENT_W = SLIDE_W - 2 * MARGIN_X  # 12.133 in

FONT_UI = "Segoe UI"
FONT_MONO = "Consolas"

# GitHub Primer Dark + Unslop Palette (zero neon, zero gradients)
C_BG = RGBColor(0x0D, 0x11, 0x17)          # #0D1117 canvas
C_CHROME = RGBColor(0x01, 0x04, 0x09)      # #010409 subtle top chrome
C_CARD = RGBColor(0x15, 0x1B, 0x23)        # #151B23 primary card
C_CARD_ALT = RGBColor(0x16, 0x1B, 0x22)    # #161B22 secondary card / table header
C_BORDER = RGBColor(0x30, 0x36, 0x3D)      # #30363D hairline border
C_BORDER_SUB = RGBColor(0x21, 0x26, 0x2D)  # #21262D muted divider

C_TEXT = RGBColor(0xF0, 0xF6, 0xFC)        # #F0F6FC primary text
C_BODY = RGBColor(0xC9, 0xD1, 0xD9)        # #C9D1D9 body text
C_MUTED = RGBColor(0x8B, 0x94, 0x9E)       # #8B949E muted caption
C_SUBTLE = RGBColor(0x6E, 0x76, 0x81)      # #6E7681 subtle footer

C_GREEN_FILL = RGBColor(0x23, 0x86, 0x36)  # #238636 solid green accent
C_GREEN = RGBColor(0x3F, 0xB9, 0x50)       # #3FB950 healthy / done
C_GREEN_TINT = RGBColor(0x13, 0x22, 0x19)  # #132219 dark green surface

C_CORAL = RGBColor(0xF7, 0x81, 0x66)       # #F78166 top progress / active
C_BLUE = RGBColor(0x58, 0xA6, 0xFF)        # #58A6FF technical accent
C_BLUE_TINT = RGBColor(0x12, 0x20, 0x31)   # #122031 dark blue surface

C_AMBER = RGBColor(0xD2, 0x99, 0x22)       # #D29922 warning / planned
C_AMBER_TINT = RGBColor(0x25, 0x1E, 0x10)  # #251E10 dark amber surface

C_RED = RGBColor(0xF8, 0x51, 0x49)         # #F85149 alert / problem
C_RED_TINT = RGBColor(0x27, 0x15, 0x18)    # #271518 dark red surface

# GitHub Linguist colors
C_LING_TS = RGBColor(0x31, 0x78, 0xC6)     # TypeScript
C_LING_JS = RGBColor(0xF1, 0xE0, 0x5A)     # JavaScript
C_LING_HTML = RGBColor(0xE3, 0x4C, 0x26)   # HTML/CSS
C_LING_OTHER = RGBColor(0x8B, 0x94, 0x9E)  # Other
C_WHITE = RGBColor(0xFF, 0xFF, 0xFF)


# ---------------------------------------------------------------------------
# Asset Generation Helpers
# ---------------------------------------------------------------------------
def render_brand_png(out_path: Path, size: int = 192) -> Path:
    """Render public/brand.svg to crisp PNG via rsvg-convert."""
    subprocess.run(
        [
            "/usr/bin/rsvg-convert",
            "-w", str(size),
            "-h", str(size),
            "-o", str(out_path),
            str(BRAND_SVG),
        ],
        check=True,
    )
    return out_path


def render_qr_png(url: str, out_path: Path, target_px: int = 600) -> Path:
    """Generate crisp high-DPI 600x600 QR code PNG with clean quiet zone."""
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=14,
        border=4,
    )
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#0D1117", back_color="#FFFFFF").convert("RGB")
    img = img.resize((target_px, target_px), Image.Resampling.NEAREST)
    img.save(out_path, format="PNG")
    return out_path


# ---------------------------------------------------------------------------
# Low-Level Drawing & Styling Primitives
# ---------------------------------------------------------------------------
def disable_shadow(shape) -> None:
    shape.shadow.inherit = False


def set_slide_bg(slide, color: RGBColor = C_BG) -> None:
    bg = slide.background
    fill = bg.fill
    fill.solid()
    fill.fore_color.rgb = color


def add_rect(
    slide,
    x: float,
    y: float,
    w: float,
    h: float,
    fill_color: RGBColor | None = C_CARD,
    border_color: RGBColor | None = C_BORDER,
    border_pt: float = 1.0,
    rounded: bool = False,
    radius: float = 0.04,
):
    shape_type = MSO_SHAPE.ROUNDED_RECTANGLE if rounded else MSO_SHAPE.RECTANGLE
    shp = slide.shapes.add_shape(shape_type, Inches(x), Inches(y), Inches(w), Inches(h))
    disable_shadow(shp)
    if rounded and len(shp.adjustments) > 0:
        shp.adjustments[0] = radius
    if fill_color is not None:
        shp.fill.solid()
        shp.fill.fore_color.rgb = fill_color
    else:
        shp.fill.background()
    if border_color is not None and border_pt > 0:
        shp.line.color.rgb = border_color
        shp.line.width = Pt(border_pt)
    else:
        shp.line.fill.background()
    return shp


def add_oval(
    slide,
    x: float,
    y: float,
    w: float,
    h: float,
    fill_color: RGBColor,
    border_color: RGBColor | None = None,
    border_pt: float = 1.5,
):
    shp = slide.shapes.add_shape(MSO_SHAPE.OVAL, Inches(x), Inches(y), Inches(w), Inches(h))
    disable_shadow(shp)
    shp.fill.solid()
    shp.fill.fore_color.rgb = fill_color
    if border_color is not None and border_pt > 0:
        shp.line.color.rgb = border_color
        shp.line.width = Pt(border_pt)
    else:
        shp.line.fill.background()
    return shp


def add_arrow_down(slide, cx: float, y: float, h: float, color: RGBColor = C_BLUE):
    """Crisp small downward arrow vector (shaft + triangle head)."""
    shaft_w = 0.032
    head_w = 0.14
    head_h = 0.10
    shaft_h = max(0.05, h - head_h)
    add_rect(slide, cx - shaft_w / 2, y, shaft_w, shaft_h, fill_color=color, border_color=None)
    tri = slide.shapes.add_shape(
        MSO_SHAPE.ISOSCELES_TRIANGLE,
        Inches(cx - head_w / 2),
        Inches(y + shaft_h - 0.01),
        Inches(head_w),
        Inches(head_h),
    )
    disable_shadow(tri)
    tri.rotation = 180
    tri.fill.solid()
    tri.fill.fore_color.rgb = color
    tri.line.fill.background()


def add_textbox(
    slide,
    x: float,
    y: float,
    w: float,
    h: float,
    text: str = "",
    font_size: float = 12,
    color: RGBColor = C_BODY,
    bold: bool = False,
    font_name: str = FONT_UI,
    align: PP_ALIGN = PP_ALIGN.LEFT,
    valign: MSO_ANCHOR = MSO_ANCHOR.TOP,
    line_spacing: float = 1.18,
    margin_lr: float = 0.04,
    margin_tb: float = 0.02,
):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    disable_shadow(tb)
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = valign
    tf.margin_left = Inches(margin_lr)
    tf.margin_right = Inches(margin_lr)
    tf.margin_top = Inches(margin_tb)
    tf.margin_bottom = Inches(margin_tb)
    if text:
        p = tf.paragraphs[0]
        p.alignment = align
        p.line_spacing = line_spacing
        run = p.add_run()
        run.text = text
        run.font.name = font_name
        run.font.size = Pt(font_size)
        run.font.bold = bold
        run.font.color.rgb = color
    return tb


def add_paragraph(
    tf,
    text: str,
    font_size: float = 11,
    color: RGBColor = C_BODY,
    bold: bool = False,
    font_name: str = FONT_UI,
    align: PP_ALIGN = PP_ALIGN.LEFT,
    space_before: float = 0,
    space_after: float = 4,
    line_spacing: float = 1.18,
    first: bool = False,
):
    p = tf.paragraphs[0] if first else tf.add_paragraph()
    p.alignment = align
    p.space_before = Pt(space_before)
    p.space_after = Pt(space_after)
    p.line_spacing = line_spacing
    run = p.add_run()
    run.text = text
    run.font.name = font_name
    run.font.size = Pt(font_size)
    run.font.bold = bold
    run.font.color.rgb = color
    return p


def add_rich_paragraph(
    tf,
    segments: list[tuple[str, float, RGBColor, bool, str]],
    align: PP_ALIGN = PP_ALIGN.LEFT,
    space_before: float = 0,
    space_after: float = 4,
    line_spacing: float = 1.18,
    first: bool = False,
):
    """segments: list of (text, font_size, color, bold, font_name)."""
    p = tf.paragraphs[0] if first else tf.add_paragraph()
    p.alignment = align
    p.space_before = Pt(space_before)
    p.space_after = Pt(space_after)
    p.line_spacing = line_spacing
    for txt, sz, col, bld, fn in segments:
        r = p.add_run()
        r.text = txt
        r.font.name = fn
        r.font.size = Pt(sz)
        r.font.bold = bld
        r.font.color.rgb = col
    return p


def add_pill(
    slide,
    x: float,
    y: float,
    w: float,
    h: float,
    text: str,
    fill_color: RGBColor = C_CARD_ALT,
    border_color: RGBColor = C_BORDER,
    text_color: RGBColor = C_BODY,
    font_size: float = 9.5,
    font_name: str = FONT_MONO,
    bold: bool = True,
):
    shp = add_rect(
        slide,
        x, y, w, h,
        fill_color=fill_color,
        border_color=border_color,
        border_pt=1.0,
        rounded=True,
        radius=0.45,
    )
    tf = shp.text_frame
    tf.word_wrap = False
    tf.vertical_anchor = MSO_ANCHOR.MIDDLE
    tf.margin_left = Inches(0.06)
    tf.margin_right = Inches(0.06)
    tf.margin_top = Inches(0.01)
    tf.margin_bottom = Inches(0.01)
    p = tf.paragraphs[0]
    p.alignment = PP_ALIGN.CENTER
    r = p.add_run()
    r.text = text
    r.font.name = font_name
    r.font.size = Pt(font_size)
    r.font.bold = bold
    r.font.color.rgb = text_color
    return shp


def style_table_cell(
    cell,
    text: str,
    fill_color: RGBColor,
    text_color: RGBColor = C_BODY,
    font_size: float = 10.5,
    bold: bool = False,
    font_name: str = FONT_UI,
    align: PP_ALIGN = PP_ALIGN.LEFT,
    border_hex: str = "30363D",
    pad_lr: float = 0.11,
    pad_tb: float = 0.06,
):
    cell.fill.solid()
    cell.fill.fore_color.rgb = fill_color
    cell.vertical_anchor = MSO_ANCHOR.MIDDLE
    cell.margin_left = Inches(pad_lr)
    cell.margin_right = Inches(pad_lr)
    cell.margin_top = Inches(pad_tb)
    cell.margin_bottom = Inches(pad_tb)

    tf = cell.text_frame
    tf.word_wrap = True
    p = tf.paragraphs[0]
    p.alignment = align
    p.line_spacing = 1.12
    p.space_before = Pt(0)
    p.space_after = Pt(0)
    r = p.add_run()
    r.text = text
    r.font.name = font_name
    r.font.size = Pt(font_size)
    r.font.bold = bold
    r.font.color.rgb = text_color

    # Set crisp 1pt solid cell borders via XML
    tcPr = cell._tc.get_or_add_tcPr()
    for edge in ("lnL", "lnR", "lnT", "lnB"):
        for existing in tcPr.findall(qn(f"a:{edge}")):
            tcPr.remove(existing)
        ln = OxmlElement(f"a:{edge}")
        ln.set("w", "12700")  # 1 pt = 12700 EMU
        ln.set("cap", "flat")
        ln.set("cmpd", "sng")
        ln.set("algn", "ctr")
        solidFill = OxmlElement("a:solidFill")
        srgbClr = OxmlElement("a:srgbClr")
        srgbClr.set("val", border_hex)
        solidFill.append(srgbClr)
        ln.append(solidFill)
        prstDash = OxmlElement("a:prstDash")
        prstDash.set("val", "solid")
        ln.append(prstDash)
        tcPr.append(ln)


def neutralize_table_style(table) -> None:
    """Remove PowerPoint default banded blue table theme overrides."""
    tblPr = table._tbl.tblPr
    for attr in ("firstRow", "lastRow", "firstCol", "lastCol", "bandRow", "bandCol"):
        tblPr.set(attr, "0")
    for style_id in tblPr.findall(qn("a:tableStyleId")):
        tblPr.remove(style_id)


def add_chrome(slide, slide_num: int, kicker: str | None = None, title: str | None = None) -> None:
    """Apply consistent Primer Dark chrome: top coral progress bar, header, minimal footer."""
    set_slide_bg(slide, C_BG)

    # Subtle background track + coral progress bar at very top
    add_rect(slide, 0.0, 0.0, SLIDE_W, 0.035, fill_color=C_CHROME, border_color=None)
    prog_w = round((slide_num / TOTAL_SLIDES) * SLIDE_W, 4)
    add_rect(slide, 0.0, 0.0, prog_w, 0.035, fill_color=C_CORAL, border_color=None)

    if kicker and title:
        add_textbox(
            slide,
            MARGIN_X, 0.36, CONTENT_W, 0.24,
            text=kicker,
            font_size=9.5,
            color=C_CORAL,
            bold=True,
            font_name=FONT_MONO,
            margin_lr=0.0,
            margin_tb=0.0,
        )
        add_textbox(
            slide,
            MARGIN_X, 0.60, CONTENT_W, 0.50,
            text=title,
            font_size=23,
            color=C_TEXT,
            bold=True,
            font_name=FONT_UI,
            margin_lr=0.0,
            margin_tb=0.0,
        )
        add_rect(slide, MARGIN_X, 1.18, CONTENT_W, 0.015, fill_color=C_BORDER_SUB, border_color=None)

    # Minimal bottom footer
    add_rect(slide, MARGIN_X, 6.96, CONTENT_W, 0.012, fill_color=C_BORDER_SUB, border_color=None)
    add_textbox(
        slide,
        MARGIN_X, 7.03, 4.5, 0.26,
        text="RepoScope · v2.1.0",
        font_size=9.5,
        color=C_SUBTLE,
        bold=False,
        font_name=FONT_UI,
        align=PP_ALIGN.LEFT,
        margin_lr=0.0,
        margin_tb=0.0,
    )
    add_textbox(
        slide,
        SLIDE_W - MARGIN_X - 1.6, 7.03, 1.6, 0.26,
        text=f"{slide_num:02d} / {TOTAL_SLIDES:02d}",
        font_size=10,
        color=C_MUTED,
        bold=False,
        font_name=FONT_MONO,
        align=PP_ALIGN.RIGHT,
        margin_lr=0.0,
        margin_tb=0.0,
    )


# ---------------------------------------------------------------------------
# Slide Builders (1 to 10)
# ---------------------------------------------------------------------------
def build_slide_1(prs: Presentation, brand_png: Path) -> None:
    """Slide 1 — Титульный лист + нативный превью-отчёт vitejs/vite."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(slide, 1)

    # Left Column (x = 0.60, w = 5.80)
    slide.shapes.add_picture(str(brand_png), Inches(0.60), Inches(1.02), width=Inches(0.76), height=Inches(0.76))
    add_pill(
        slide,
        1.52, 1.22, 2.95, 0.36,
        text="v2.1.0 · MIT · 7 мин + вопросы",
        fill_color=C_CARD_ALT,
        border_color=C_BORDER,
        text_color=C_BLUE,
        font_size=9.5,
        font_name=FONT_MONO,
        bold=True,
    )

    add_textbox(
        slide,
        0.60, 1.98, 5.80, 0.88,
        text="RepoScope",
        font_size=46,
        color=C_TEXT,
        bold=True,
        font_name=FONT_UI,
        margin_lr=0.0,
        margin_tb=0.0,
    )
    add_rect(slide, 0.60, 2.92, 1.15, 0.05, fill_color=C_CORAL, border_color=None)

    add_textbox(
        slide,
        0.60, 3.18, 5.75, 1.55,
        text=(
            "Комплексная оценка GitHub-репозиториев за секунды: "
            "Health Score, CI/CD, ИИ-аудит и инженерные сигналы"
        ),
        font_size=16.5,
        color=C_BODY,
        bold=False,
        font_name=FONT_UI,
        line_spacing=1.32,
        margin_lr=0.0,
        margin_tb=0.0,
    )

    # Platform pills row
    add_pill(slide, 0.60, 5.05, 1.15, 0.38, "Web", C_GREEN_TINT, C_GREEN_FILL, C_GREEN, 10, FONT_UI, True)
    add_pill(slide, 1.88, 5.05, 1.72, 0.38, "Desktop · 5 ОС", C_CARD_ALT, C_BORDER, C_TEXT, 10, FONT_UI, True)
    add_pill(slide, 3.73, 5.05, 2.52, 0.38, "Chrome / Firefox / Opera", C_CARD_ALT, C_BORDER, C_TEXT, 10, FONT_UI, True)

    add_textbox(
        slide,
        0.60, 5.68, 5.75, 0.60,
        text="GitHub REST API  ·  Формула web-3  ·  Конструктор критериев\nОткрытый исходный код под лицензией MIT",
        font_size=10.5,
        color=C_MUTED,
        font_name=FONT_UI,
        line_spacing=1.35,
        margin_lr=0.0,
        margin_tb=0.0,
    )

    # Right Column — Native PowerPoint UI Preview Card (vitejs/vite)
    cx, cy, cw, ch = 6.72, 0.88, 6.01, 5.72
    add_rect(slide, cx, cy, cw, ch, fill_color=C_CARD, border_color=C_BORDER, border_pt=1.2, rounded=True, radius=0.03)

    # Top card header strip
    add_rect(slide, cx + 0.02, cy + 0.02, cw - 0.04, 0.64, fill_color=C_CHROME, border_color=None)
    add_rect(slide, cx, cy + 0.66, cw, 0.015, fill_color=C_BORDER, border_color=None)

    tb_repo = add_textbox(slide, cx + 0.24, cy + 0.16, 2.95, 0.36, margin_lr=0.0, margin_tb=0.0)
    add_rich_paragraph(
        tb_repo.text_frame,
        [
            ("vitejs / ", 14, C_MUTED, False, FONT_MONO),
            ("vite", 14, C_TEXT, True, FONT_MONO),
        ],
        first=True,
    )
    add_pill(slide, cx + 3.40, cy + 0.19, 0.78, 0.28, "Public", C_CARD_ALT, C_BORDER, C_BODY, 8.5, FONT_MONO, False)
    add_pill(slide, cx + 4.26, cy + 0.19, 0.68, 0.28, "main", C_CARD_ALT, C_BORDER, C_BODY, 8.5, FONT_MONO, False)
    add_pill(slide, cx + 5.02, cy + 0.19, 0.76, 0.28, "web-3", C_BLUE_TINT, C_BLUE, C_BLUE, 8.5, FONT_MONO, True)

    # Score tile + Breakdown bars
    sx, sy = cx + 0.24, cy + 0.88
    add_rect(slide, sx, sy, 1.84, 1.80, fill_color=C_GREEN_TINT, border_color=C_GREEN_FILL, border_pt=1.2, rounded=True, radius=0.06)
    add_textbox(slide, sx, sy + 0.14, 1.84, 0.76, "95", 38, C_GREEN, True, FONT_MONO, PP_ALIGN.CENTER, MSO_ANCHOR.MIDDLE, margin_lr=0, margin_tb=0)
    add_textbox(slide, sx, sy + 0.90, 1.84, 0.26, "из 100 баллов", 10.5, C_TEXT, True, FONT_UI, PP_ALIGN.CENTER, margin_lr=0, margin_tb=0)
    add_textbox(slide, sx, sy + 1.15, 1.84, 0.24, "Health Score", 9.5, C_MUTED, False, FONT_UI, PP_ALIGN.CENTER, margin_lr=0, margin_tb=0)
    # Mini score bar
    add_rect(slide, sx + 0.22, sy + 1.50, 1.40, 0.10, fill_color=C_BG, border_color=None, rounded=True, radius=0.4)
    add_rect(slide, sx + 0.22, sy + 1.50, 1.40 * 0.95, 0.10, fill_color=C_GREEN, border_color=None, rounded=True, radius=0.4)

    # Right breakdown 4 criteria
    bx = sx + 2.06
    bw = cw - 0.24 - 2.06 - 0.24  # 3.47 in
    metrics = [
        ("Активность (≤14 дн.)", "25 / 25", 1.00, C_GREEN),
        ("GitHub Actions (push)", "20 / 25", 0.80, C_GREEN),
        ("Файлы тестов (≥3)", "15 / 15", 1.00, C_GREEN),
        ("Релизы, README, MIT", "35 / 35", 1.00, C_GREEN),
    ]
    for idx, (label, val, ratio, col) in enumerate(metrics):
        ry = sy + idx * 0.455
        add_textbox(slide, bx, ry, bw - 0.85, 0.24, label, 9.5, C_BODY, False, FONT_UI, margin_lr=0, margin_tb=0)
        add_textbox(slide, bx + bw - 0.85, ry, 0.85, 0.24, val, 9.5, C_TEXT, True, FONT_MONO, PP_ALIGN.RIGHT, margin_lr=0, margin_tb=0)
        add_rect(slide, bx, ry + 0.27, bw, 0.08, fill_color=C_BORDER_SUB, border_color=None, rounded=True, radius=0.4)
        add_rect(slide, bx, ry + 0.27, bw * ratio, 0.08, fill_color=col, border_color=None, rounded=True, radius=0.4)

    # Engineering signals 2x2 grid
    gy = sy + 1.98
    add_textbox(slide, sx, gy, cw - 0.48, 0.24, "ИНЖЕНЕРНЫЕ СИГНАЛЫ", 9, C_MUTED, True, FONT_MONO, margin_lr=0, margin_tb=0)
    signals = [
        ("✓  GitHub Actions: 4 / 5", C_GREEN),
        ("✓  Тесты: Найдены (≥3)", C_GREEN),
        ("✓  Лицензия: MIT", C_GREEN),
        ("✓  Активные релизы · 82f8375", C_BLUE),
    ]
    sig_w = (cw - 0.48 - 0.16) / 2
    for i, (stxt, scol) in enumerate(signals):
        col_i = i % 2
        row_i = i // 2
        px = sx + col_i * (sig_w + 0.16)
        py = gy + 0.28 + row_i * 0.46
        add_rect(slide, px, py, sig_w, 0.38, fill_color=C_CARD_ALT, border_color=C_BORDER, border_pt=0.8, rounded=True, radius=0.14)
        add_textbox(slide, px + 0.10, py + 0.04, sig_w - 0.16, 0.30, stxt, 9.5, scol, True, FONT_UI, valign=MSO_ANCHOR.MIDDLE, margin_lr=0, margin_tb=0)

    # Linguist bar section
    ly = gy + 1.32
    add_textbox(slide, sx, ly, cw - 0.48, 0.24, "ЯЗЫКИ РЕПОЗИТОРИЯ (GITHUB LINGUIST)", 9, C_MUTED, True, FONT_MONO, margin_lr=0, margin_tb=0)
    bar_w = cw - 0.48
    bar_y = ly + 0.30
    bar_h = 0.15
    langs = [
        ("TypeScript", "84,9%", 0.849, C_LING_TS),
        ("JavaScript", "8,3%", 0.083, C_LING_JS),
        ("HTML / CSS", "4,1%", 0.041, C_LING_HTML),
        ("Другие", "2,7%", 0.027, C_LING_OTHER),
    ]
    cur_x = sx
    for idx, (_, _, pct, col) in enumerate(langs):
        seg_w = bar_w * pct if idx < len(langs) - 1 else (sx + bar_w - cur_x)
        add_rect(slide, cur_x, bar_y, max(0.06, seg_w - 0.02), bar_h, fill_color=col, border_color=None)
        cur_x += seg_w

    # Legend items (strictly within sx .. sx + bar_w)
    leg_y = bar_y + 0.24
    leg_specs = [
        (0.00, 1.38),
        (1.52, 1.28),
        (2.94, 1.24),
        (4.30, 1.06),
    ]
    for (name, pct_str, _, col), (offset, lbl_w) in zip(langs, leg_specs):
        lx = sx + offset
        add_rect(slide, lx, leg_y + 0.07, 0.11, 0.11, fill_color=col, border_color=None, rounded=True, radius=0.3)
        tb_l = add_textbox(slide, lx + 0.15, leg_y, lbl_w, 0.28, margin_lr=0, margin_tb=0)
        add_rich_paragraph(
            tb_l.text_frame,
            [
                (f"{name} ", 8.8, C_BODY, False, FONT_UI),
                (pct_str, 8.8, C_MUTED, True, FONT_MONO),
            ],
            first=True,
        )

    # Bottom slice caption inside card
    add_textbox(
        slide,
        sx, cy + ch - 0.34, bar_w, 0.24,
        text="Реальный срез отчёта · дек. 2026 · 1 ошибка CI снижает балл со 100 до 95",
        font_size=8.8,
        color=C_SUBTLE,
        font_name=FONT_UI,
        margin_lr=0,
        margin_tb=0,
    )


def build_slide_2(prs: Presentation) -> None:
    """Slide 2 — Проблематика, цель, задачи, термины и СНТР РФ."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        2,
        "02 / ПРОБЛЕМАТИКА, ЦЕЛЬ И ЗАДАЧИ",
        "Почему звёзд GitHub недостаточно для выбора зависимостей",
    )

    lx = MARGIN_X
    lw = 6.22

    # Card 1: Проблема
    add_rect(slide, lx, 1.38, lw, 1.68, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.04)
    add_rect(slide, lx, 1.38, 0.07, 1.68, fill_color=C_RED, border_color=None)
    add_textbox(slide, lx + 0.22, 1.48, lw - 0.34, 0.28, "ПРОБЛЕМА", 10, C_RED, True, FONT_MONO, margin_lr=0, margin_tb=0)
    tb_p = add_textbox(slide, lx + 0.22, 1.76, lw - 0.34, 1.24, margin_lr=0, margin_tb=0)
    probs = [
        "Звёзды GitHub не отражают живую поддержку, CI-статус и риск заброшенности кода.",
        "Ручной аудит коммитов, Actions, тестов и лицензии отнимает 20–30 минут на проект.",
        "Массовая ИИ-генерация усиливает риск скрытых дефектов и уязвимостей в зависимостях.",
    ]
    for i, line in enumerate(probs):
        add_rich_paragraph(
            tb_p.text_frame,
            [("—  ", 10.5, C_RED, True, FONT_UI), (line, 10.5, C_BODY, False, FONT_UI)],
            space_after=4,
            line_spacing=1.18,
            first=(i == 0),
        )

    # Card 2: Цель
    add_rect(slide, lx, 3.22, lw, 0.96, fill_color=C_BLUE_TINT, border_color=C_BLUE, border_pt=1.0, rounded=True, radius=0.06)
    add_rect(slide, lx, 3.22, 0.07, 0.96, fill_color=C_BLUE, border_color=None)
    add_textbox(slide, lx + 0.22, 3.31, lw - 0.34, 0.24, "ЦЕЛЬ ПРОЕКТА", 10, C_BLUE, True, FONT_MONO, margin_lr=0, margin_tb=0)
    add_textbox(
        slide, lx + 0.22, 3.56, lw - 0.34, 0.56,
        text="Создать открытую кроссплатформенную систему для объективной оценки качества, активности и рисков GitHub-репозиториев за секунды.",
        font_size=10.8, color=C_TEXT, bold=False, line_spacing=1.20, margin_lr=0, margin_tb=0,
    )

    # Card 3: 5 Задач
    add_rect(slide, lx, 4.34, lw, 2.44, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.04)
    add_textbox(slide, lx + 0.22, 4.44, lw - 0.34, 0.26, "5 КЛЮЧЕВЫХ ЗАДАЧ", 10, C_CORAL, True, FONT_MONO, margin_lr=0, margin_tb=0)
    tb_t = add_textbox(slide, lx + 0.22, 4.74, lw - 0.34, 1.96, margin_lr=0, margin_tb=0)
    tasks = [
        ("01", "Разработать прозрачную формулу Health Score web-3 и конструктор критериев."),
        ("02", "Автоматизировать сбор CI/CD, тестов, Bus Factor, SECURITY.md и ИИ-сигналов."),
        ("03", "Внедрить ИИ-разбор исходного кода с фильтром секретов и приватным режимом."),
        ("04", "Выпустить Web, Desktop (5 ОС) и расширение (3 браузера) с единым входом."),
        ("05", "Подтвердить надёжность автотестами и апробацией на реальных проектах."),
    ]
    for i, (num, txt) in enumerate(tasks):
        add_rich_paragraph(
            tb_t.text_frame,
            [(f"{num}  ", 10, C_CORAL, True, FONT_MONO), (txt, 10.2, C_BODY, False, FONT_UI)],
            space_after=4,
            line_spacing=1.15,
            first=(i == 0),
        )

    # Right Column (x = 7.06, w = 5.67)
    rx = 7.06
    rw = SLIDE_W - MARGIN_X - rx  # 5.673

    # Card 4: Основные термины
    add_rect(slide, rx, 1.38, rw, 3.50, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.04)
    add_textbox(slide, rx + 0.22, 1.48, rw - 0.40, 0.26, "ОСНОВНЫЕ ТЕРМИНЫ", 10, C_BLUE, True, FONT_MONO, margin_lr=0, margin_tb=0)
    terms = [
        ("Health Score", "Интегральный индекс поддержки проекта (0–100) по коммитам, CI, тестам и документации."),
        ("Bus Factor", "Доля вклада ключевых авторов — риск остановки проекта при уходе одного разработчика."),
        ("CI/CD-сигналы", "Статус последних запусков GitHub Actions, наличие тестов, lockfile и SECURITY.md."),
        ("Linguist-стек", "Точное распределение языков программирования по классификации GitHub Linguist."),
        ("OAuth PKCE / Sync", "Безопасный вход и сквозная синхронизация сессии между Web, Desktop и расширением."),
    ]
    for i, (term, desc) in enumerate(terms):
        ty = 1.82 + i * 0.60
        if i > 0:
            add_rect(slide, rx + 0.22, ty - 0.06, rw - 0.44, 0.01, fill_color=C_BORDER_SUB, border_color=None)
        tb_term = add_textbox(slide, rx + 0.22, ty, rw - 0.42, 0.54, margin_lr=0, margin_tb=0)
        add_rich_paragraph(
            tb_term.text_frame,
            [
                (f"{term} — ", 10.2, C_BLUE, True, FONT_MONO),
                (desc, 10.0, C_BODY, False, FONT_UI),
            ],
            line_spacing=1.15,
            first=True,
        )

    # Card 5: Соответствие СНТР РФ
    add_rect(slide, rx, 5.04, rw, 1.74, fill_color=C_GREEN_TINT, border_color=C_GREEN_FILL, border_pt=1.2, rounded=True, radius=0.04)
    add_rect(slide, rx, 5.04, 0.09, 1.74, fill_color=C_GREEN, border_color=None)
    add_textbox(slide, rx + 0.24, 5.16, rw - 0.38, 0.28, "СООТВЕТСТВИЕ ПРИОРИТЕТАМ СНТР РФ", 10, C_GREEN, True, FONT_MONO, margin_lr=0, margin_tb=0)
    add_textbox(
        slide, rx + 0.24, 5.48, rw - 0.38, 1.22,
        text=(
            "Переход к передовым технологиям проектирования и создания "
            "высокотехнологичной продукции: автоматизация инженерного аудита "
            "исходного кода, контроль качества open-source зависимостей и "
            "снижение рисков цепочки поставок ПО."
        ),
        font_size=10.6, color=C_TEXT, line_spacing=1.24, margin_lr=0, margin_tb=0,
    )


def build_slide_3(prs: Presentation) -> None:
    """Slide 3 — Целевая аудитория и Решение / гипотеза."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        3,
        "03 / ЦЕЛЕВАЯ АУДИТОРИЯ И АРХИТЕКТУРА",
        "Для кого создан RepoScope и как устроено решение",
    )

    # Left Column: 4 Audience cards (Боль → Сценарий)
    lx, lw = MARGIN_X, 5.76
    add_textbox(slide, lx, 1.34, lw, 0.24, "ЦЕЛЕВАЯ АУДИТОРИЯ (БОЛЬ → СЦЕНАРИЙ)", 9.5, C_MUTED, True, FONT_MONO, margin_lr=0, margin_tb=0)

    audience = [
        (
            "Разработчики и тимлиды",
            C_GREEN,
            "Боль: выбор библиотек по числу звёзд приводит к заброшенным зависимостям.",
            "Сценарий: сравнение до 3 репо по CI, релизам и Health Score за 30 секунд.",
        ),
        (
            "Тех-рекрутеры и преподаватели",
            C_BLUE,
            "Боль: долгий ручной просмотр десятков портфолио и учебных проектов.",
            "Сценарий: быстрый срез активности коммитов, тестов и признаков ИИ-кода.",
        ),
        (
            "OSS-мейнтейнеры",
            C_CORAL,
            "Боль: сложно увидеть пробелы инженерной гигиены своего проекта.",
            "Сценарий: чек-лист сигналов качества до релиза и экспорт сводки в Markdown.",
        ),
        (
            "AppSec-инженеры",
            C_AMBER,
            "Боль: риски цепочки поставок ПО и утечки при аудите закрытых репо.",
            "Сценарий: проверка SECURITY.md, lockfile и приватный режим без отправки в ИИ.",
        ),
    ]
    card_h = 1.18
    gap = 0.14
    for i, (role, accent, pain, scen) in enumerate(audience):
        cy = 1.64 + i * (card_h + gap)
        add_rect(slide, lx, cy, lw, card_h, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.05)
        add_rect(slide, lx, cy, 0.065, card_h, fill_color=accent, border_color=None)
        add_textbox(slide, lx + 0.20, cy + 0.09, lw - 0.32, 0.26, role, 11.5, C_TEXT, True, FONT_UI, margin_lr=0, margin_tb=0)
        tb = add_textbox(slide, lx + 0.20, cy + 0.37, lw - 0.32, 0.76, margin_lr=0, margin_tb=0)
        add_rich_paragraph(
            tb.text_frame,
            [("Боль: ", 9.5, C_MUTED, True, FONT_UI), (pain.replace("Боль: ", ""), 9.5, C_BODY, False, FONT_UI)],
            space_after=2,
            line_spacing=1.14,
            first=True,
        )
        add_rich_paragraph(
            tb.text_frame,
            [("Сценарий: ", 9.5, accent, True, FONT_UI), (scen.replace("Сценарий: ", ""), 9.5, C_TEXT, False, FONT_UI)],
            space_after=0,
            line_spacing=1.14,
            first=False,
        )

    # Right Column: Hypothesis + Architecture flow diagram
    rx = 6.62
    rw = SLIDE_W - MARGIN_X - rx  # 6.113

    # Hypothesis Card
    add_rect(slide, rx, 1.38, rw, 1.54, fill_color=C_GREEN_TINT, border_color=C_GREEN_FILL, border_pt=1.2, rounded=True, radius=0.04)
    add_rect(slide, rx, 1.38, 0.08, 1.54, fill_color=C_CORAL, border_color=None)
    add_textbox(slide, rx + 0.22, 1.48, rw - 0.36, 0.24, "ИНЖЕНЕРНАЯ ГИПОТЕЗА", 9.5, C_CORAL, True, FONT_MONO, margin_lr=0, margin_tb=0)
    add_textbox(
        slide, rx + 0.22, 1.74, rw - 0.36, 0.38,
        text="25 мин ручного аудита  →  < 30 сек",
        font_size=17.5, color=C_GREEN, bold=True, font_name=FONT_MONO, margin_lr=0, margin_tb=0,
    )
    add_textbox(
        slide, rx + 0.22, 2.16, rw - 0.36, 0.68,
        text="Агрегация сигналов GitHub API, настраиваемый скоринг и ИИ-аудит в одном окне кратно ускоряют проверку кода без потери объективности.",
        font_size=10.3, color=C_BODY, line_spacing=1.20, margin_lr=0, margin_tb=0,
    )

    # Architecture Diagram Container
    ay, ah = 3.10, 3.68
    add_rect(slide, rx, ay, rw, ah, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.04)
    add_textbox(slide, rx + 0.22, ay + 0.12, rw - 0.44, 0.24, "АРХИТЕКТУРА РЕШЕНИЯ", 9.5, C_MUTED, True, FONT_MONO, margin_lr=0, margin_tb=0)

    inner_x = rx + 0.24
    inner_w = rw - 0.48
    center_x = inner_x + inner_w / 2

    # Node 1: GitHub REST API
    add_rect(slide, inner_x, ay + 0.46, inner_w, 0.66, fill_color=C_CARD_ALT, border_color=C_BLUE, border_pt=1.2, rounded=True, radius=0.08)
    tb_n1 = add_textbox(slide, inner_x + 0.12, ay + 0.50, inner_w - 0.24, 0.58, margin_lr=0, margin_tb=0)
    add_paragraph(tb_n1.text_frame, "GitHub REST API", 11.5, C_BLUE, True, FONT_MONO, PP_ALIGN.CENTER, space_after=1, first=True)
    add_paragraph(tb_n1.text_frame, "Коммиты · Actions · Релизы · Тесты · Контрибьюторы · Приватные репо", 9.2, C_BODY, False, FONT_UI, PP_ALIGN.CENTER, space_after=0)

    # Arrow 1 -> 2
    add_arrow_down(slide, center_x, ay + 1.15, 0.24, C_BLUE)

    # Node 2: Core
    add_rect(slide, inner_x, ay + 1.42, inner_w, 0.86, fill_color=C_BLUE_TINT, border_color=C_BLUE, border_pt=1.4, rounded=True, radius=0.07)
    tb_n2 = add_textbox(slide, inner_x + 0.14, ay + 1.48, inner_w - 0.28, 0.74, margin_lr=0, margin_tb=0)
    add_paragraph(tb_n2.text_frame, "Ядро RepoScope", 12, C_TEXT, True, FONT_UI, PP_ALIGN.CENTER, space_after=2, first=True)
    add_paragraph(
        tb_n2.text_frame,
        "Скоринг web-3  ·  Конструктор критериев  ·  AES-256-GCM Sync  ·  ИИ-аудит",
        9.4, C_BODY, False, FONT_UI, PP_ALIGN.CENTER, space_after=0,
    )

    # Branching connector bar + 3 arrows down to 3 clients
    c_gap = 0.14
    c_w = (inner_w - 2 * c_gap) / 3
    client_centers = [inner_x + i * (c_w + c_gap) + c_w / 2 for i in range(3)]
    add_rect(slide, center_x - 0.015, ay + 2.28, 0.03, 0.12, fill_color=C_GREEN, border_color=None)
    add_rect(slide, client_centers[0], ay + 2.38, client_centers[2] - client_centers[0], 0.028, fill_color=C_GREEN, border_color=None)
    for ccx in client_centers:
        add_arrow_down(slide, ccx, ay + 2.39, 0.22, C_GREEN)

    # 3 Client cards
    clients = [
        ("Web", "Веб-анализатор\nRender · 0 deps", C_GREEN_TINT, C_GREEN),
        ("Desktop", "PySide6 (Qt6)\n5 ОС · v2.1.0", C_CARD_ALT, C_CORAL),
        ("Расширение", "Manifest V3\nChrome · FF · Opera", C_CARD_ALT, C_AMBER),
    ]
    for i, (ctitle, cdesc, cfill, ccol) in enumerate(clients):
        cx_i = inner_x + i * (c_w + c_gap)
        add_rect(slide, cx_i, ay + 2.64, c_w, 0.86, fill_color=cfill, border_color=ccol, border_pt=1.1, rounded=True, radius=0.07)
        tb_c = add_textbox(slide, cx_i + 0.08, ay + 2.70, c_w - 0.16, 0.74, margin_lr=0, margin_tb=0)
        add_paragraph(tb_c.text_frame, ctitle, 11, ccol, True, FONT_UI, PP_ALIGN.CENTER, space_after=2, first=True)
        add_paragraph(tb_c.text_frame, cdesc, 8.8, C_BODY, False, FONT_UI, PP_ALIGN.CENTER, space_after=0, line_spacing=1.14)


def build_slide_4(prs: Presentation) -> None:
    """Slide 4 — Сравнительный анализ аналогов (native PowerPoint Table)."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        4,
        "04 / СРАВНИТЕЛЬНЫЙ АНАЛИЗ АНАЛОГОВ",
        "Сопоставление RepoScope с существующими инструментами",
    )

    rows, cols = 7, 6
    tbl_shape = slide.shapes.add_table(rows, cols, Inches(MARGIN_X), Inches(1.44), Inches(CONTENT_W), Inches(4.66))
    table = tbl_shape.table
    neutralize_table_style(table)

    col_widths = [3.933, 1.72, 1.62, 1.62, 1.62, 1.62]
    for idx, w in enumerate(col_widths):
        table.columns[idx].width = Inches(w)

    row_heights = [0.64, 0.67, 0.67, 0.67, 0.67, 0.67, 0.67]
    for idx, h in enumerate(row_heights):
        table.rows[idx].height = Inches(h)

    headers = [
        "Критерий сравнения",
        "RepoScope",
        "OpenSSF\nScorecard",
        "Snyk\nAdvisor",
        "GitHub\nInsights",
        "Libraries.io",
    ]
    for c, htxt in enumerate(headers):
        is_rs = c == 1
        style_table_cell(
            table.cell(0, c),
            htxt,
            fill_color=C_GREEN_TINT if is_rs else C_CARD_ALT,
            text_color=C_GREEN if is_rs else C_TEXT,
            font_size=10.5,
            bold=True,
            font_name=FONT_UI,
            align=PP_ALIGN.LEFT if c == 0 else PP_ALIGN.CENTER,
            border_hex="238636" if is_rs else "30363D",
        )

    data = [
        ("Web + Desktop + Расширение браузера", "✓ Все 3", "CLI / API", "Только Web", "Только Web", "Только Web"),
        ("Конструктор весов и своих правил", "✓ Полный", "Частично", "—", "—", "—"),
        ("Детектор ИИ-контрибьюторов (Co-authored-by)", "✓ Да", "—", "—", "—", "—"),
        ("Встроенный ИИ-разбор кода с фильтром секретов", "✓ Да", "—", "—", "—", "—"),
        ("Приватные репо без утечки данных", "✓ Да", "Через CLI", "Платно", "Внутри GH", "—"),
        ("Open-Source (MIT), бесплатно без вендор-лока", "✓ MIT", "✓ Apache-2.0", "Закрытый", "Платформа", "✓ AGPL"),
    ]

    for r_idx, row_vals in enumerate(data, start=1):
        row_bg = C_CARD if r_idx % 2 == 1 else C_BG
        for c_idx, val in enumerate(row_vals):
            is_rs = c_idx == 1
            if is_rs:
                fill_c = C_GREEN_TINT
                txt_c = C_GREEN
                bld = True
                bhex = "238636"
            elif c_idx == 0:
                fill_c = row_bg
                txt_c = C_TEXT
                bld = False
                bhex = "30363D"
            else:
                fill_c = row_bg
                bhex = "30363D"
                if val.startswith("✓"):
                    txt_c = C_GREEN
                    bld = True
                elif val == "—":
                    txt_c = C_SUBTLE
                    bld = False
                elif val in ("Платно", "Закрытый"):
                    txt_c = C_RED
                    bld = False
                else:
                    txt_c = C_MUTED
                    bld = False

            style_table_cell(
                table.cell(r_idx, c_idx),
                val,
                fill_color=fill_c,
                text_color=txt_c,
                font_size=10.3 if c_idx == 0 else 10.0,
                bold=bld,
                font_name=FONT_UI,
                align=PP_ALIGN.LEFT if c_idx == 0 else PP_ALIGN.CENTER,
                border_hex=bhex,
            )

    # Bottom takeaway callout
    add_rect(slide, MARGIN_X, 6.24, CONTENT_W, 0.56, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.08)
    add_rect(slide, MARGIN_X, 6.24, 0.08, 0.56, fill_color=C_GREEN, border_color=None)
    tb_out = add_textbox(slide, MARGIN_X + 0.22, 6.30, CONTENT_W - 0.36, 0.44, valign=MSO_ANCHOR.MIDDLE, margin_lr=0, margin_tb=0)
    add_rich_paragraph(
        tb_out.text_frame,
        [
            ("Вывод: ", 11, C_GREEN, True, FONT_UI),
            (
                "RepoScope — единственный открытый MIT-инструмент, объединяющий Web, Desktop и расширение, "
                "конструктор критериев, детектор ИИ-вклада и защищённый ИИ-аудит кода.",
                10.8, C_TEXT, False, FONT_UI,
            ),
        ],
        first=True,
    )


def build_slide_5(prs: Presentation) -> None:
    """Slide 5 — Используемые технологии (3 top + 2 wider bottom cards)."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        5,
        "05 / ИСПОЛЬЗУЕМЫЕ ТЕХНОЛОГИИ",
        "Технологический стек: минимализм, скорость и безопасность",
    )

    def draw_tech_card(x: float, y: float, w: float, h: float, tag: str, title: str, accent: RGBColor, bullets: list[str]):
        add_rect(slide, x, y, w, h, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.04)
        add_rect(slide, x, y, w, 0.06, fill_color=accent, border_color=None)
        add_textbox(slide, x + 0.20, y + 0.16, w - 0.40, 0.22, tag, 9, accent, True, FONT_MONO, margin_lr=0, margin_tb=0)
        add_textbox(slide, x + 0.20, y + 0.39, w - 0.40, 0.32, title, 13.5, C_TEXT, True, FONT_UI, margin_lr=0, margin_tb=0)
        add_rect(slide, x + 0.20, y + 0.77, w - 0.40, 0.012, fill_color=C_BORDER_SUB, border_color=None)

        tb = add_textbox(slide, x + 0.20, y + 0.88, w - 0.38, h - 0.98, margin_lr=0, margin_tb=0)
        for idx, b in enumerate(bullets):
            add_rich_paragraph(
                tb.text_frame,
                [("—  ", 10.3, accent, True, FONT_UI), (b, 10.3, C_BODY, False, FONT_UI)],
                space_after=6,
                line_spacing=1.20,
                first=(idx == 0),
            )

    # Top row: 3 cards
    top_gap = 0.22
    top_w = (CONTENT_W - 2 * top_gap) / 3  # 3.898 in
    top_y, top_h = 1.42, 2.58

    draw_tech_card(
        MARGIN_X, top_y, top_w, top_h,
        "WEB CLIENT", "Frontend (Web)", C_BLUE,
        [
            "Vanilla ES Modules, HTML5, CSS Primer + Unslop без тяжёлых фреймворков.",
            "Строгий CSP (style-src 'self'), полный отказ от innerHTML.",
            "История до 50 отчётов, сравнение и экспорт в Markdown / JSON.",
        ],
    )
    draw_tech_card(
        MARGIN_X + top_w + top_gap, top_y, top_w, top_h,
        "BACKEND & AUTH", "Backend и авторизация", C_GREEN,
        [
            "Node.js 22 / 24, ноль лишних внешних npm-зависимостей.",
            "AES-256-GCM cookie-сессии на 1 год, OAuth PKCE + refresh_token.",
            "Развёртывание на Render + Valkey для квот и защиты от нагрузки.",
        ],
    )
    draw_tech_card(
        MARGIN_X + 2 * (top_w + top_gap), top_y, top_w, top_h,
        "DESKTOP APP", "Приложение для ПК", C_CORAL,
        [
            "Python 3 + PySide6 (Qt6), нативный тёмный интерфейс.",
            "Loopback OAuth-синхронизация, локальное хранилище с правами 0600.",
            "Нативные пакеты Windows, macOS, Debian, Arch и Fedora (v2.1.0).",
        ],
    )

    # Bottom row: 2 wider cards
    bot_gap = 0.23
    bot_w = (CONTENT_W - bot_gap) / 2  # 5.9515 in
    bot_y, bot_h = 4.22, 2.54

    draw_tech_card(
        MARGIN_X, bot_y, bot_w, bot_h,
        "BROWSER EXTENSION", "Расширение браузера (MV3)", C_AMBER,
        [
            "Manifest V3 (v0.3.0) с единой формулой оценки web-3 и мгновенной сводкой на странице GitHub.",
            "Автосинхронизация сессии сайта через storage.local без фонового отслеживания вкладок.",
            "Детерминированные сборки для Chrome / Edge, Firefox AMO и Opera Add-ons с SHA-256.",
        ],
    )
    draw_tech_card(
        MARGIN_X + bot_w + bot_gap, bot_y, bot_w, bot_h,
        "AI & SECURITY", "ИИ-анализ и защита данных", C_BLUE,
        [
            "Поддержка OpenRouter, Cloudflare Workers AI (Gemma 4 / GLM 4.7 Flash) и CLODEX.",
            "Проверка доказательств строго по путям и фрагментам исходных файлов репозитория.",
            "Автоматический фильтр утечки секретов и жёсткий запрет отправки приватных репо в ИИ.",
        ],
    )


def build_slide_6(prs: Presentation, qr_png: Path) -> None:
    """Slide 6 — Результаты, тесты, апробация и QR-код GitHub."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        6,
        "06 / РЕЗУЛЬТАТЫ И АПРОБАЦИЯ",
        "Подтверждено автотестами и реальными репозиториями GitHub",
    )

    # Left Column (62% width -> 7.66 in)
    lx = MARGIN_X
    lw = 7.66

    # 4 KPI Tiles
    kpi_gap = 0.16
    kpi_w = (lw - 3 * kpi_gap) / 4  # 1.795 in
    kpi_y, kpi_h = 1.44, 1.24
    kpis = [
        ("116", "веб и серверных\nавтотестов", C_GREEN),
        ("92", "десктоп-тестов\n(PySide6 / ядро)", C_BLUE),
        ("5 ОС", "установщиков\nрелиза v2.1.0", C_CORAL),
        ("3", "браузера MV3\n(версия v0.3.0)", C_AMBER),
    ]
    for i, (val, lbl, col) in enumerate(kpis):
        kx = lx + i * (kpi_w + kpi_gap)
        add_rect(slide, kx, kpi_y, kpi_w, kpi_h, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.06)
        add_rect(slide, kx, kpi_y, kpi_w, 0.05, fill_color=col, border_color=None)
        add_textbox(slide, kx + 0.08, kpi_y + 0.14, kpi_w - 0.16, 0.50, val, 26, col, True, FONT_MONO, PP_ALIGN.CENTER, MSO_ANCHOR.MIDDLE, margin_lr=0, margin_tb=0)
        add_textbox(slide, kx + 0.08, kpi_y + 0.68, kpi_w - 0.16, 0.48, lbl, 9.5, C_BODY, False, FONT_UI, PP_ALIGN.CENTER, line_spacing=1.15, margin_lr=0, margin_tb=0)

    # Approbation Table section header
    ty = 2.90
    add_textbox(slide, lx, ty, 5.4, 0.28, "АПРОБАЦИЯ НА РЕАЛЬНЫХ ПРОЕКТАХ GITHUB", 10, C_TEXT, True, FONT_MONO, margin_lr=0, margin_tb=0)
    add_textbox(slide, lx + 5.4, ty, lw - 5.4, 0.28, "Срез дек. 2026", 9.5, C_MUTED, False, FONT_MONO, PP_ALIGN.RIGHT, margin_lr=0, margin_tb=0)

    # Native Table (3 cols x 5 rows)
    tbl_shape = slide.shapes.add_table(5, 3, Inches(lx), Inches(3.24), Inches(lw), Inches(3.52))
    table = tbl_shape.table
    neutralize_table_style(table)

    t_widths = [2.02, 3.22, 2.42]
    for idx, w in enumerate(t_widths):
        table.columns[idx].width = Inches(w)
    t_heights = [0.52, 0.75, 0.75, 0.75, 0.75]
    for idx, h in enumerate(t_heights):
        table.rows[idx].height = Inches(h)

    t_headers = ["Репозиторий", "Факты GitHub", "Вывод RepoScope"]
    for c, htxt in enumerate(t_headers):
        style_table_cell(table.cell(0, c), htxt, C_CARD_ALT, C_TEXT, 10, True, FONT_UI, PP_ALIGN.LEFT)

    app_rows = [
        ("vitejs/vite", "TS 84,9% · Actions 4/5 · MIT", "Health Score 95 / 100", C_GREEN, C_GREEN_TINT),
        ("chartjs/Chart.js", "67 902 звёзд · релиз 6 дек. 2026 (v4.6.3)", "CI 5 из 5 · MIT", C_GREEN, C_GREEN_TINT),
        ("apache/echarts", "68 032 звёзд · релиз 19 мая 2026 (6.1.0)", "CI push 0 запусков · Apache-2.0", C_AMBER, C_AMBER_TINT),
        ("heydamir/unslop", "Упоминает AI / vibecoding в README", "0 ложных срабатываний ИИ", C_BLUE, C_BLUE_TINT),
    ]
    for r_idx, (repo, facts, verdict, vcol, vbg) in enumerate(app_rows, start=1):
        row_bg = C_CARD if r_idx % 2 == 1 else C_BG
        style_table_cell(table.cell(r_idx, 0), repo, row_bg, C_BLUE, 9.8, True, FONT_MONO, PP_ALIGN.LEFT)
        style_table_cell(table.cell(r_idx, 1), facts, row_bg, C_BODY, 9.6, False, FONT_UI, PP_ALIGN.LEFT)
        style_table_cell(table.cell(r_idx, 2), verdict, vbg, vcol, 9.6, True, FONT_UI, PP_ALIGN.LEFT)

    # Right Column (34% width -> 4.21 in): QR Code Card
    qx = lx + lw + 0.26  # 8.52 in
    qw = SLIDE_W - MARGIN_X - qx  # 4.213 in
    qy, qh = 1.44, 5.32
    add_rect(slide, qx, qy, qw, qh, fill_color=C_CARD, border_color=C_BORDER, border_pt=1.2, rounded=True, radius=0.04)
    add_rect(slide, qx, qy, qw, 0.05, fill_color=C_GREEN, border_color=None)

    add_textbox(
        slide, qx + 0.20, qy + 0.18, qw - 0.40, 0.34,
        text="Исходный код на GitHub",
        font_size=13.5, color=C_TEXT, bold=True, align=PP_ALIGN.CENTER, margin_lr=0, margin_tb=0,
    )

    # High-DPI QR image inside crisp white backing frame
    qr_size = 2.86
    qr_left = qx + (qw - qr_size) / 2
    qr_top = qy + 0.68
    add_rect(slide, qr_left - 0.08, qr_top - 0.08, qr_size + 0.16, qr_size + 0.16, fill_color=C_WHITE, border_color=C_BORDER, border_pt=1.0, rounded=True, radius=0.04)
    slide.shapes.add_picture(str(qr_png), Inches(qr_left), Inches(qr_top), width=Inches(qr_size), height=Inches(qr_size))

    # Plain monospace URL (ZERO hyperlink!)
    add_textbox(
        slide, qx + 0.18, qr_top + qr_size + 0.24, qw - 0.36, 0.56,
        text="github.com/petrucco15-sudo/\nreposcope-web-render",
        font_size=10.5, color=C_BLUE, bold=True, font_name=FONT_MONO, align=PP_ALIGN.CENTER, line_spacing=1.25, margin_lr=0, margin_tb=0,
    )
    add_textbox(
        slide, qx + 0.20, qr_top + qr_size + 0.86, qw - 0.40, 0.54,
        text="Отсканируйте для перехода в репозиторий\nMIT · Releases · SHA256SUMS",
        font_size=9.5, color=C_MUTED, align=PP_ALIGN.CENTER, line_spacing=1.30, margin_lr=0, margin_tb=0,
    )


def build_slide_7(prs: Presentation) -> None:
    """Slide 7 — Живая демонстрация (spacious presentation divider)."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(slide, 7)

    # Centered coral pill
    pill_w = 1.80
    add_pill(
        slide,
        (SLIDE_W - pill_w) / 2, 0.88, pill_w, 0.36,
        text="LIVE DEMO",
        fill_color=C_RED_TINT,
        border_color=C_CORAL,
        text_color=C_CORAL,
        font_size=10.5,
        font_name=FONT_MONO,
        bold=True,
    )

    # Big heading
    add_textbox(
        slide,
        MARGIN_X, 1.40, CONTENT_W, 0.78,
        text="Живая демонстрация",
        font_size=42, color=C_TEXT, bold=True, align=PP_ALIGN.CENTER, margin_lr=0, margin_tb=0,
    )
    add_textbox(
        slide,
        MARGIN_X, 2.22, CONTENT_W, 0.42,
        text="Проверка реального репозитория в браузере, десктопе и расширении",
        font_size=15.5, color=C_BODY, align=PP_ALIGN.CENTER, margin_lr=0, margin_tb=0,
    )

    # Non-clickable prominent monospace URL callout box
    url_w = 7.90
    url_x = (SLIDE_W - url_w) / 2
    add_rect(slide, url_x, 2.90, url_w, 0.78, fill_color=C_CARD_ALT, border_color=C_BLUE, border_pt=1.5, rounded=True, radius=0.10)
    add_textbox(
        slide,
        url_x + 0.20, 2.94, url_w - 0.40, 0.70,
        text="reposcope-5z6p.onrender.com/analyzer",
        font_size=19, color=C_TEXT, bold=True, font_name=FONT_MONO, align=PP_ALIGN.CENTER, valign=MSO_ANCHOR.MIDDLE, margin_lr=0, margin_tb=0,
    )

    # 3 horizontal numbered step cards
    step_gap = 0.28
    step_w = (CONTENT_W - 2 * step_gap) / 3  # 3.857 in
    step_y, step_h = 4.10, 2.46

    steps = [
        (
            "01", C_GREEN,
            "Анализ репо и критерии",
            "Запуск проверки реального проекта, расчёт Health Score по формуле web-3 и живая перенастройка весов в конструкторе критериев.",
        ),
        (
            "02", C_BLUE,
            "Сквозной вечный вход",
            "Демонстрация единой GitHub-сессии и автоматической синхронизации между Web-сайтом, Desktop (PySide6) и расширением браузера.",
        ),
        (
            "03", C_CORAL,
            "ИИ-разбор и сравнение",
            "Разбор архитектуры по исходникам с защитой от утечки секретов, чат по коду и табличное сравнение нескольких проектов.",
        ),
    ]
    for i, (num, col, title, desc) in enumerate(steps):
        sx = MARGIN_X + i * (step_w + step_gap)
        add_rect(slide, sx, step_y, step_w, step_h, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.05)
        add_rect(slide, sx, step_y, step_w, 0.055, fill_color=col, border_color=None)
        add_textbox(slide, sx + 0.22, step_y + 0.20, 0.90, 0.48, num, 24, col, True, FONT_MONO, margin_lr=0, margin_tb=0)
        add_textbox(slide, sx + 0.22, step_y + 0.72, step_w - 0.44, 0.36, title, 13.5, C_TEXT, True, FONT_UI, margin_lr=0, margin_tb=0)
        add_textbox(slide, sx + 0.22, step_y + 1.14, step_w - 0.44, 1.18, desc, 10.6, C_BODY, False, FONT_UI, line_spacing=1.24, margin_lr=0, margin_tb=0)


def build_slide_8(prs: Presentation) -> None:
    """Slide 8 — Трудности, ошибки и инженерные решения (2x2 grid)."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        8,
        "08 / ИНЖЕНЕРНЫЕ ВЫЗОВЫ",
        "Трудности разработки, ошибки и найденные решения",
    )

    challenges = [
        (
            "01", "Ложные срабатывания детектора ИИ",
            "Наивный поиск слов в README помечал проекты, которые лишь обсуждают ИИ-инструменты (например, heydamir/unslop).",
            "Контекстный анализ формулировок + проверка реальных ИИ-контрибьюторов и заголовков Co-authored-by.",
        ),
        (
            "02", "Сброс сессии и 8-часовой TTL токена",
            "После сна инстанса Render память процесса очищалась, а токены GitHub App истекали каждые 8 часов.",
            "AES-256-GCM sealed cookie на 1 год + автоматическое обновление через refresh_token и кросс-синхронизация.",
        ),
        (
            "03", "Лимит GitHub API и строгий CSP",
            "Анонимный лимит 60 req/h быстро исчерпывался, а политика style-src 'self' блокировала inline-стили.",
            "Единый вход с лимитом 5 000 req/h, кэширование ответов и переход на data-* атрибуты вместо inline CSS.",
        ),
        (
            "04", "Фрагментация сборок под 5 ОС и 3 браузера",
            "Разные форматы пакетов (.exe, .deb, .pkg.tar.zst, .rpm, .dmg) и требования магазинов расширений усложняли релизы.",
            "Автоматизированный GitHub Actions релиз с SHA256SUMS и детерминированные ZIP-архивы расширений.",
        ),
    ]

    gap_x, gap_y = 0.28, 0.26
    card_w = (CONTENT_W - gap_x) / 2  # 5.9265 in
    card_h = 2.54

    for idx, (num, title, prob, sol) in enumerate(challenges):
        col_i = idx % 2
        row_i = idx // 2
        cx = MARGIN_X + col_i * (card_w + gap_x)
        cy = 1.44 + row_i * (card_h + gap_y)

        add_rect(slide, cx, cy, card_w, card_h, fill_color=C_CARD, border_color=C_BORDER, rounded=True, radius=0.04)

        # Card header
        add_textbox(slide, cx + 0.20, cy + 0.14, 0.48, 0.30, num, 12, C_CORAL, True, FONT_MONO, margin_lr=0, margin_tb=0)
        add_textbox(slide, cx + 0.66, cy + 0.14, card_w - 0.84, 0.32, title, 12.8, C_TEXT, True, FONT_UI, margin_lr=0, margin_tb=0)
        add_rect(slide, cx + 0.20, cy + 0.52, card_w - 0.40, 0.012, fill_color=C_BORDER_SUB, border_color=None)

        # Problem block
        add_pill(slide, cx + 0.20, cy + 0.64, 1.12, 0.26, "ПРОБЛЕМА", C_RED_TINT, C_RED, C_RED, 8.5, FONT_MONO, True)
        add_textbox(
            slide, cx + 0.20, cy + 0.94, card_w - 0.40, 0.56,
            text=prob, font_size=10.0, color=C_BODY, line_spacing=1.18, margin_lr=0, margin_tb=0,
        )

        # Solution block
        add_pill(slide, cx + 0.20, cy + 1.56, 1.12, 0.26, "РЕШЕНИЕ", C_GREEN_TINT, C_GREEN_FILL, C_GREEN, 8.5, FONT_MONO, True)
        add_textbox(
            slide, cx + 0.20, cy + 1.86, card_w - 0.40, 0.58,
            text=sol, font_size=10.2, color=C_TEXT, line_spacing=1.18, margin_lr=0, margin_tb=0,
        )


def build_slide_9(prs: Presentation) -> None:
    """Slide 9 — Дорожная карта и планы развития (unified 6-stage timeline)."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        9,
        "09 / ДОРОЖНАЯ КАРТА И ПЛАНЫ РАЗВИТИЯ",
        "Пройденные этапы и вектор дальнейшего развития RepoScope",
    )

    # Top Legend
    add_rect(slide, MARGIN_X, 1.38, 0.14, 0.14, fill_color=C_GREEN, border_color=None, rounded=True, radius=0.4)
    add_textbox(slide, MARGIN_X + 0.22, 1.33, 2.80, 0.24, "Выполнено (Этапы 1–4)", 10, C_GREEN, True, FONT_UI, margin_lr=0, margin_tb=0)

    add_rect(slide, MARGIN_X + 3.20, 1.38, 0.14, 0.14, fill_color=C_BLUE, border_color=None, rounded=True, radius=0.4)
    add_textbox(slide, MARGIN_X + 3.42, 1.33, 2.30, 0.24, "Ближайший план (Этап 5)", 10, C_BLUE, True, FONT_UI, margin_lr=0, margin_tb=0)

    add_rect(slide, MARGIN_X + 5.95, 1.38, 0.14, 0.14, fill_color=C_AMBER, border_color=None, rounded=True, radius=0.4)
    add_textbox(slide, MARGIN_X + 6.17, 1.33, 2.40, 0.24, "Перспектива (Этап 6)", 10, C_AMBER, True, FONT_UI, margin_lr=0, margin_tb=0)

    # Unified Horizontal 6-Stage Timeline Rail (y = 1.88)
    node_d = 0.46
    rail_y = 1.98
    col_span = CONTENT_W / 6
    centers = [MARGIN_X + col_span * (i + 0.5) for i in range(6)]

    # Completed line (1 -> 4)
    add_rect(slide, centers[0], rail_y - 0.025, centers[3] - centers[0], 0.05, fill_color=C_GREEN, border_color=None)
    # Transition line (4 -> 5)
    add_rect(slide, centers[3], rail_y - 0.025, centers[4] - centers[3], 0.05, fill_color=C_BLUE, border_color=None)
    # Future line (5 -> 6)
    add_rect(slide, centers[4], rail_y - 0.025, centers[5] - centers[4], 0.05, fill_color=C_AMBER, border_color=None)

    rail_labels = [
        ("01", "Ядро web-3", C_GREEN, C_GREEN_TINT),
        ("02", "Desktop 5 ОС", C_GREEN, C_GREEN_TINT),
        ("03", "MV3 и ИИ", C_GREEN, C_GREEN_TINT),
        ("04", "Sync и Primer", C_GREEN, C_GREEN_TINT),
        ("05", "Магазины и CI", C_BLUE, C_BLUE_TINT),
        ("06", "GitLab / Gitea", C_AMBER, C_AMBER_TINT),
    ]
    for cx_n, (num, short_lbl, col, bg_c) in zip(centers, rail_labels):
        add_oval(slide, cx_n - node_d / 2, rail_y - node_d / 2, node_d, node_d, fill_color=bg_c, border_color=col, border_pt=2.0)
        add_textbox(slide, cx_n - node_d / 2, rail_y - node_d / 2, node_d, node_d, num, 10.5, col, True, FONT_MONO, PP_ALIGN.CENTER, MSO_ANCHOR.MIDDLE, margin_lr=0, margin_tb=0)
        add_textbox(slide, cx_n - 0.90, rail_y + 0.27, 1.80, 0.24, short_lbl, 9.5, col, True, FONT_UI, PP_ALIGN.CENTER, margin_lr=0, margin_tb=0)

    # Row 1: Completed Stages 1-4 (4 balanced cards)
    add_textbox(slide, MARGIN_X, 2.66, CONTENT_W, 0.24, "ВЫПОЛНЕНО · ЭТАПЫ 1–4", 9.5, C_GREEN, True, FONT_MONO, margin_lr=0, margin_tb=0)
    done_gap = 0.20
    done_w = (CONTENT_W - 3 * done_gap) / 4  # 2.883 in
    done_y, done_h = 2.94, 1.84

    done_stages = [
        ("01", "Ядро web-3 и Web", "Формула Health Score web-3, веб-анализатор на Render, графики коммитов и сравнение."),
        ("02", "Desktop под 5 ОС", "Приложение на PySide6 и нативные установщики Windows, macOS, Debian, Arch, Fedora (v2.1.0)."),
        ("03", "Расширения и ИИ", "Расширения Chrome, Firefox, Opera (MV3), ИИ-разбор кода с фильтром секретов и чат."),
        ("04", "Конструктор и Sync", "Конструктор весов и правил, дизайн Primer + Unslop и вечная кросс-синхронизация входа."),
    ]
    for i, (num, title, desc) in enumerate(done_stages):
        sx = MARGIN_X + i * (done_w + done_gap)
        add_rect(slide, sx, done_y, done_w, done_h, fill_color=C_CARD, border_color=C_GREEN_FILL, border_pt=1.0, rounded=True, radius=0.05)
        add_rect(slide, sx, done_y, done_w, 0.05, fill_color=C_GREEN, border_color=None)
        add_pill(slide, sx + 0.16, done_y + 0.16, 1.34, 0.24, f"ЭТАП {num} · ГОТОВО", C_GREEN_TINT, C_GREEN_FILL, C_GREEN, 8.2, FONT_MONO, True)
        add_textbox(slide, sx + 0.16, done_y + 0.48, done_w - 0.32, 0.30, title, 11.8, C_TEXT, True, FONT_UI, margin_lr=0, margin_tb=0)
        add_textbox(slide, sx + 0.16, done_y + 0.82, done_w - 0.32, 0.92, desc, 9.8, C_BODY, False, FONT_UI, line_spacing=1.20, margin_lr=0, margin_tb=0)

    # Row 2: Planned Stages 5-6 (2 wide cards)
    add_textbox(slide, MARGIN_X, 4.94, CONTENT_W, 0.24, "ПЛАНЫ ДАЛЬНЕЙШЕГО РАЗВИТИЯ · ЭТАПЫ 5–6", 9.5, C_BLUE, True, FONT_MONO, margin_lr=0, margin_tb=0)
    plan_gap = 0.23
    plan_w = (CONTENT_W - plan_gap) / 2  # 5.95 in
    plan_y, plan_h = 5.22, 1.56

    planned = [
        (
            "ЭТАП 05 · В ПЛАНАХ", C_BLUE, C_BLUE_TINT,
            "Магазины расширений, GitHub Action и CLI-бейдж",
            "Завершение публикации в Chrome Web Store, Firefox AMO и Opera Add-ons; выпуск официального GitHub Action и CLI-бейджа для автоматической проверки Pull Request.",
        ),
        (
            "ЭТАП 06 · ПЕРСПЕКТИВА", C_AMBER, C_AMBER_TINT,
            "GitLab / Gitea, командные профили и динамика",
            "Расширение поддержки на GitLab и Gitea, обмен командными JSON-профилями критериев оценки и трекинг динамики Health Score во времени.",
        ),
    ]
    for i, (badge, col, tint, title, desc) in enumerate(planned):
        px = MARGIN_X + i * (plan_w + plan_gap)
        add_rect(slide, px, plan_y, plan_w, plan_h, fill_color=C_CARD, border_color=col, border_pt=1.1, rounded=True, radius=0.05)
        add_rect(slide, px, plan_y, 0.07, plan_h, fill_color=col, border_color=None)
        add_pill(slide, px + 0.22, plan_y + 0.16, 1.85, 0.25, badge, tint, col, col, 8.3, FONT_MONO, True)
        add_textbox(slide, px + 0.22, plan_y + 0.48, plan_w - 0.38, 0.30, title, 12.2, C_TEXT, True, FONT_UI, margin_lr=0, margin_tb=0)
        add_textbox(slide, px + 0.22, plan_y + 0.82, plan_w - 0.38, 0.66, desc, 10.1, C_BODY, False, FONT_UI, line_spacing=1.20, margin_lr=0, margin_tb=0)


def build_slide_10(prs: Presentation) -> None:
    """Slide 10 — Команда и контакты (3 editable native cards + closing bar)."""
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    add_chrome(
        slide,
        10,
        "10 / КОМАНДА И КОНТАКТЫ",
        "Команда проекта и обратная связь",
    )

    members = [
        (
            "P", C_BLUE, C_BLUE_TINT,
            "@petrucco15-sudo",
            "Архитектура, разработка и выпуск",
            [
                ("GitHub:", "github.com/petrucco15-sudo"),
                ("Telegram:", "@..."),
                ("Email:", "..."),
            ],
        ),
        (
            "02", C_MUTED, C_CARD_ALT,
            "[ Имя Фамилия ]",
            "[ Роль в команде ]",
            [
                ("GitHub:", "@..."),
                ("Telegram:", "@..."),
                ("Email:", "..."),
            ],
        ),
        (
            "03", C_MUTED, C_CARD_ALT,
            "[ Имя Фамилия ]",
            "[ Роль в команде ]",
            [
                ("GitHub:", "@..."),
                ("Telegram:", "@..."),
                ("Email:", "..."),
            ],
        ),
    ]

    gap = 0.30
    cw = (CONTENT_W - 2 * gap) / 3  # 3.844 in
    cy, ch = 1.62, 3.68

    for i, (initials, accent, av_bg, name, role, contacts) in enumerate(members):
        cx = MARGIN_X + i * (cw + gap)
        is_primary = i == 0
        add_rect(
            slide, cx, cy, cw, ch,
            fill_color=C_CARD,
            border_color=C_BLUE if is_primary else C_BORDER,
            border_pt=1.2 if is_primary else 1.0,
            rounded=True,
            radius=0.04,
        )
        add_rect(slide, cx, cy, cw, 0.06, fill_color=accent, border_color=None)

        # Avatar badge
        av_d = 0.66
        add_oval(slide, cx + 0.24, cy + 0.26, av_d, av_d, fill_color=av_bg, border_color=accent, border_pt=1.4)
        add_textbox(slide, cx + 0.24, cy + 0.26, av_d, av_d, initials, 16, accent, True, FONT_MONO, PP_ALIGN.CENTER, MSO_ANCHOR.MIDDLE, margin_lr=0, margin_tb=0)

        # Editable name & role
        add_textbox(slide, cx + 0.24, cy + 1.08, cw - 0.48, 0.38, name, 16, C_TEXT, True, FONT_UI, margin_lr=0, margin_tb=0)
        add_textbox(slide, cx + 0.24, cy + 1.48, cw - 0.48, 0.36, role, 11.2, accent, False, FONT_UI, margin_lr=0, margin_tb=0)

        add_rect(slide, cx + 0.24, cy + 1.96, cw - 0.48, 0.012, fill_color=C_BORDER_SUB, border_color=None)

        # Editable contact lines (plain text, NO hyperlinks!)
        tb_c = add_textbox(slide, cx + 0.24, cy + 2.16, cw - 0.48, 1.32, margin_lr=0, margin_tb=0)
        for j, (k, v) in enumerate(contacts):
            add_rich_paragraph(
                tb_c.text_frame,
                [
                    (f"{k}  ", 10.8, C_MUTED, True, FONT_UI),
                    (v, 10.6, C_BODY if is_primary else C_MUTED, False, FONT_MONO),
                ],
                space_after=11,
                line_spacing=1.24,
                first=(j == 0),
            )

    # Closing Summary Bar (NOT clickable!)
    by, bh = 5.62, 1.12
    add_rect(slide, MARGIN_X, by, CONTENT_W, bh, fill_color=C_CARD, border_color=C_BORDER, border_pt=1.2, rounded=True, radius=0.05)
    add_rect(slide, MARGIN_X, by, 0.09, bh, fill_color=C_GREEN, border_color=None)

    add_textbox(
        slide,
        MARGIN_X + 0.28, by + 0.16, CONTENT_W - 0.56, 0.36,
        text="reposcope-5z6p.onrender.com   ·   github.com/petrucco15-sudo/reposcope-web-render",
        font_size=13, color=C_BLUE, bold=True, font_name=FONT_MONO, align=PP_ALIGN.CENTER, margin_lr=0, margin_tb=0,
    )
    tb_bot = add_textbox(slide, MARGIN_X + 0.28, by + 0.60, CONTENT_W - 0.56, 0.36, margin_lr=0, margin_tb=0)
    add_rich_paragraph(
        tb_bot.text_frame,
        [
            ("MIT License   ·   v2.1.0   ·   ", 11.5, C_MUTED, False, FONT_UI),
            ("Готовы ответить на вопросы", 12, C_GREEN, True, FONT_UI),
        ],
        align=PP_ALIGN.CENTER,
        first=True,
    )


# ---------------------------------------------------------------------------
# Main Entrypoint
# ---------------------------------------------------------------------------
def build_presentation() -> Path:
    prs = Presentation()
    prs.slide_width = Inches(SLIDE_W)
    prs.slide_height = Inches(SLIDE_H)

    with tempfile.TemporaryDirectory(prefix="reposcope_pptx_") as tmp_dir:
        tmp = Path(tmp_dir)
        brand_png = render_brand_png(tmp / "brand.png", size=192)
        qr_png = render_qr_png(GITHUB_REPO_URL, tmp / "github_qr.png", target_px=600)

        build_slide_1(prs, brand_png)
        build_slide_2(prs)
        build_slide_3(prs)
        build_slide_4(prs)
        build_slide_5(prs)
        build_slide_6(prs, qr_png)
        build_slide_7(prs)
        build_slide_8(prs)
        build_slide_9(prs)
        build_slide_10(prs)

        OUTPUT_PPTX.parent.mkdir(parents=True, exist_ok=True)
        prs.save(str(OUTPUT_PPTX))

    return OUTPUT_PPTX


if __name__ == "__main__":
    out = build_presentation()
    size_kb = os.path.getsize(out) / 1024
    print(f"Generated {out} ({size_kb:.1f} KB)")
