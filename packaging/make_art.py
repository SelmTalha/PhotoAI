"""Simgeleri ve koyu kurulum sihirbazı görsellerini çizer (build_release.py çalıştırır).

    assets/modelmanager.ico                      Model Yöneticisi simgesi
    packaging/installer-art/wizard-*.bmp         Hoş geldiniz / Bitti sayfasındaki uzun görsel
    packaging/installer-art/wizard-small-*.bmp   diğer sayfaların sağ üstündeki küçük görsel
"""

from __future__ import annotations

import os
import struct
import sys
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
if os.name == "nt":
    os.environ.setdefault("QT_QPA_FONTDIR", os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts"))

from PySide6.QtCore import QBuffer, QByteArray, QIODevice, QPointF, QRectF, Qt  # noqa: E402
from PySide6.QtGui import (QColor, QFont, QGuiApplication, QImage, QLinearGradient, QPainter,  # noqa: E402
                           QPainterPath, QPen, QRadialGradient)

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "packaging" / "installer-art"
VIOLET, AMBER = QColor("#8b7cff"), QColor("#ffcf6b")
BG, TEXT, MUTED = QColor("#141419"), QColor("#ececf2"), QColor("#8f8ea3")
SCALES = (1.0, 1.25, 1.5, 1.75, 2.0, 2.25, 2.5)


def logo(p: QPainter, r: QRectF, badge: bool = False) -> None:
    """Photo AI'ın mercek logosu (uygulama ve tepsi simgesiyle aynı çizim)."""
    g = QLinearGradient(r.topLeft(), r.bottomRight())
    g.setColorAt(0, VIOLET)
    g.setColorAt(1, AMBER)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(g)
    p.drawEllipse(r)
    p.setBrush(QColor(24, 24, 30))
    p.drawEllipse(r.adjusted(r.width() * .25, r.height() * .25, -r.width() * .25, -r.height() * .25))
    p.setBrush(QColor("white"))
    p.drawEllipse(r.adjusted(r.width() * .4, r.height() * .4, -r.width() * .4, -r.height() * .4))
    if badge:  # Model Yöneticisi: sağ altta indirme rozeti
        s = r.width() * .46
        b = QRectF(r.right() - s * .92, r.bottom() - s * .92, s, s)
        p.setBrush(QColor(20, 20, 26))
        p.drawEllipse(b.adjusted(-s * .1, -s * .1, s * .1, s * .1))
        p.setBrush(AMBER)
        p.drawEllipse(b)
        pen = QPen(QColor(20, 20, 26), max(1.0, s * .13), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap,
                   Qt.PenJoinStyle.RoundJoin)
        p.setPen(pen)
        cx = b.center().x()
        p.drawLine(QPointF(cx, b.top() + s * .24), QPointF(cx, b.bottom() - s * .3))
        path = QPainterPath(QPointF(cx - s * .2, b.bottom() - s * .46))
        path.lineTo(QPointF(cx, b.bottom() - s * .27))
        path.lineTo(QPointF(cx + s * .2, b.bottom() - s * .46))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawPath(path)
        p.setPen(Qt.PenStyle.NoPen)


def write_ico(path: Path, badge: bool) -> None:
    pngs = []
    for size in (16, 20, 24, 32, 40, 48, 64, 128, 256):
        img = QImage(size, size, QImage.Format.Format_ARGB32)
        img.fill(Qt.GlobalColor.transparent)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        m = size * 0.04
        logo(p, QRectF(m, m, size - 2 * m, size - 2 * m), badge)
        p.end()
        ba = QByteArray()
        buf = QBuffer(ba)
        buf.open(QIODevice.OpenModeFlag.WriteOnly)
        img.save(buf, "PNG")
        pngs.append((size, bytes(ba)))
    out = struct.pack("<HHH", 0, 1, len(pngs))
    offset = 6 + 16 * len(pngs)
    for size, data in pngs:
        s = 0 if size >= 256 else size
        out += struct.pack("<BBBBHHII", s, s, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    out += b"".join(d for _, d in pngs)
    path.write_bytes(out)


def large(scale: float) -> QImage:
    w, h = round(164 * scale), round(314 * scale)
    img = QImage(w, h, QImage.Format.Format_RGB32)
    img.fill(BG)
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    s = scale
    glow = QRadialGradient(QPointF(w * .5, h * .3), w * 1.1)
    glow.setColorAt(0, QColor(139, 124, 255, 70))
    glow.setColorAt(.6, QColor(255, 207, 107, 14))
    glow.setColorAt(1, QColor(20, 20, 25, 0))
    p.fillRect(img.rect(), glow)
    # ince ışık çizgileri
    p.setPen(QPen(QColor(139, 124, 255, 18), max(1.0, s)))
    for i in range(-h, w, round(16 * s)):
        p.drawLine(QPointF(i, h), QPointF(i + h * .6, 0))
    size = 78 * s
    logo(p, QRectF((w - size) / 2, 56 * s, size, size))
    f = QFont("Segoe UI", 1)
    f.setPixelSize(round(28 * s))
    f.setWeight(QFont.Weight.Bold)
    p.setFont(f)
    p.setPen(TEXT)
    p.drawText(QRectF(0, 148 * s, w, 38 * s), Qt.AlignmentFlag.AlignHCenter, "Photo AI")
    f2 = QFont("Segoe UI", 1)
    f2.setPixelSize(round(10.5 * s))
    p.setFont(f2)
    p.setPen(MUTED)
    p.drawText(QRectF(10 * s, 188 * s, w - 20 * s, 40 * s), Qt.AlignmentFlag.AlignHCenter | Qt.TextFlag.TextWordWrap,
               "Katmanlı yapay zekâ\nfotoğraf düzenleyici")
    bar = QLinearGradient(QPointF(w * .3, 0), QPointF(w * .7, 0))
    bar.setColorAt(0, VIOLET)
    bar.setColorAt(1, AMBER)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(bar)
    p.drawRoundedRect(QRectF(w * .3, 240 * s, w * .4, 3 * s), 1.5 * s, 1.5 * s)
    f3 = QFont("Segoe UI", 1)
    f3.setPixelSize(round(9 * s))
    p.setFont(f3)
    p.setPen(QColor("#5c5b6e"))
    p.drawText(QRectF(0, h - 30 * s, w, 16 * s), Qt.AlignmentFlag.AlignHCenter, "Fooocus · FaceFusion · Gemini")
    edge = QLinearGradient(QPointF(0, 0), QPointF(0, h))
    edge.setColorAt(0, QColor(139, 124, 255, 0))
    edge.setColorAt(.5, QColor(139, 124, 255, 150))
    edge.setColorAt(1, QColor(255, 207, 107, 0))
    p.fillRect(QRectF(w - max(1.0, s), 0, max(1.0, s), h), edge)
    p.end()
    return img


def small(scale: float) -> QImage:
    w = h = round(55 * scale)
    img = QImage(w, h, QImage.Format.Format_RGB32)
    img.fill(QColor("#1e1e1e"))  # Inno Setup'ın koyu sayfa başlığı
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    m = w * .14
    logo(p, QRectF(m, m, w - 2 * m, h - 2 * m))
    p.end()
    return img


def main() -> int:
    QGuiApplication.instance() or QGuiApplication(sys.argv)
    write_ico(ROOT / "assets" / "modelmanager.ico", badge=True)
    ART.mkdir(parents=True, exist_ok=True)
    for sc in SCALES:
        tag = str(round(sc * 100))
        large(sc).save(str(ART / f"wizard-{tag}.bmp"), "BMP")
        small(sc).save(str(ART / f"wizard-small-{tag}.bmp"), "BMP")
    large(2.0).save(str(ART / "preview-large.png"), "PNG")
    print(f"Simgeler ve sihirbaz görselleri hazır: {ART}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
