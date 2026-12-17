# Photo AI · Rapor PDF'lerini sayfa sayfa JPEG'e çevirir (İstatistik sayfası için önbellek)
# Kullanım: python report_pages.py <pdf> <çıkış_klasörü>
import json
import os
import sys

try:
    import pymupdf as fitz
except ImportError:
    import fitz  # eski PyMuPDF sürümleri


def main():
    pdf_path, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    doc = fitz.open(pdf_path)
    pages = []
    for i, page in enumerate(doc):
        # Uzun kenar ~1600 px: tam ekran okumada net, dosya boyutu makul
        long_side = max(page.rect.width, page.rect.height) or 1
        zoom = 1600.0 / long_side
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
        name = f'p{i + 1}.jpg'
        pix.save(os.path.join(out_dir, name), jpg_quality=86)
        tz = 360.0 / long_side
        thumb = page.get_pixmap(matrix=fitz.Matrix(tz, tz), alpha=False)
        tname = f't{i + 1}.jpg'
        thumb.save(os.path.join(out_dir, tname), jpg_quality=80)
        text = page.get_text().strip()
        first = next((ln.strip() for ln in text.splitlines() if ln.strip()), '')
        pages.append({
            'n': i + 1, 'file': name, 'thumb': tname,
            'w': pix.width, 'h': pix.height,
            'landscape': page.rect.width > page.rect.height,
            'heading': first[:140], 'images': len(page.get_images()),
        })
    meta = {'pages': pages, 'pageCount': doc.page_count, 'title': (doc.metadata or {}).get('title') or ''}
    with open(os.path.join(out_dir, 'meta.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False)
    print('ok', doc.page_count)


if __name__ == '__main__':
    main()
