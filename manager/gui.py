"""PhotoAI Model Yöneticisi arayüzü (PySide6)."""

from __future__ import annotations

import ctypes
import json
import os
import subprocess
import sys
import time
import traceback
from pathlib import Path
from typing import Callable

from PySide6.QtCore import QObject, QSize, Qt, QThread, QTimer, QUrl, Signal
from PySide6.QtGui import QDesktopServices, QFont, QFontDatabase, QIcon, QTextCursor
from PySide6.QtWidgets import (QAbstractItemView, QApplication, QButtonGroup, QCheckBox, QComboBox, QFileDialog,
                               QFrame, QGridLayout, QHBoxLayout, QHeaderView, QLabel, QLineEdit, QMainWindow,
                               QMessageBox, QPlainTextEdit, QProgressBar, QPushButton, QRadioButton, QScrollArea,
                               QSizePolicy, QStackedWidget, QTableWidget, QTableWidgetItem, QVBoxLayout, QWidget)

from . import APP_NAME, COPYRIGHT, __version__
from . import catalog as cat
from . import components as comp
from . import doctor
from . import theme as T
from .classify import TARGETS, classify, scan_sources, target_dir
from .jobs import Cancelled, Ctx, JobError, download, human
from .paths import Layout, bundled

Step = tuple[str, Callable[[Ctx], None]]


# ====================================================================== iş yürütücü
class Worker(QThread):
    log = Signal(str)
    progress = Signal(float, str)
    step = Signal(int, str)            # running | done | failed | cancelled | skipped
    done = Signal(bool, str)

    def __init__(self, steps: list[Step], logfile: Path | None, stop_on_error: bool = False):
        super().__init__()
        self.steps = steps
        self.logfile = logfile
        self.stop_on_error = stop_on_error
        self.ctx = Ctx(log=self.log.emit, progress=self.progress.emit, logfile=logfile)

    def cancel(self) -> None:
        self.ctx.cancel()

    def pause(self) -> None:
        self.ctx.pause()

    def resume(self) -> None:
        self.ctx.resume()

    def run(self) -> None:
        failed: list[str] = []
        cancelled = False
        for i, (title, fn) in enumerate(self.steps):
            if cancelled or (failed and self.stop_on_error):
                self.step.emit(i, "skipped")
                continue
            self.step.emit(i, "running")
            self.progress.emit(-1, title + "…")
            try:
                self.ctx.check()  # duraklatıldıysa sonraki adıma geçmeden bekle
                fn(self.ctx)
                self.step.emit(i, "done")
            except Cancelled:
                cancelled = True
                self.ctx.log("■ İptal edildi")
                self.step.emit(i, "cancelled")
            except Exception as exc:  # her hata günlüğe, iş sürer
                failed.append(title)
                self.ctx.log(f"✗ {title}: {exc}")
                if not isinstance(exc, JobError) and self.logfile:
                    try:
                        with open(self.logfile, "a", encoding="utf-8") as fh:
                            fh.write(traceback.format_exc())
                    except OSError:
                        pass
                self.step.emit(i, "failed")
        if cancelled:
            self.done.emit(False, "İptal edildi")
        elif failed:
            self.done.emit(False, "Tamamlanamadı: " + ", ".join(failed))
        else:
            self.done.emit(True, "Tamamlandı")


# ====================================================================== küçük yardımcılar
def icon_font(size: int = 13) -> QFont:
    fams = set(QFontDatabase.families())
    f = QFont(T.ICON_FONT if T.ICON_FONT in fams else T.ICON_FALLBACK)
    f.setPixelSize(size)
    return f


def glyph(ch: str, color: str = T.MUTED, size: int = 16) -> QLabel:
    lab = QLabel(ch)
    fam = icon_font(size).family()
    lab.setStyleSheet(f"color:{color}; background:transparent; font-family:'{fam}'; font-size:{size}px;")
    lab.setProperty("glyphStyle", f"background:transparent; font-family:'{fam}'; font-size:{size}px;")
    lab.setFixedWidth(size + 8)
    lab.setAlignment(Qt.AlignmentFlag.AlignCenter)
    return lab


def chip(text: str, color: str) -> QLabel:
    from PySide6.QtGui import QColor
    c = QColor(color)
    lab = QLabel(text)
    lab.setObjectName("chip")
    lab.setStyleSheet(f"background: rgba({c.red()},{c.green()},{c.blue()},40); color: {color};")
    return lab


def label(text: str, name: str = "", wrap: bool = False) -> QLabel:
    lab = QLabel(text)
    if name:
        lab.setObjectName(name)
    lab.setWordWrap(wrap)
    lab.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse) if name == "muted" else None
    return lab


def button(text: str, name: str = "", cb: Callable | None = None, tip: str = "") -> QPushButton:
    b = QPushButton(text)
    if name:
        b.setObjectName(name)
    if cb:
        b.clicked.connect(cb)
    if tip:
        b.setToolTip(tip)
    b.setCursor(Qt.CursorShape.PointingHandCursor)
    return b


def card() -> tuple[QFrame, QVBoxLayout]:
    f = QFrame()
    f.setObjectName("card")
    lay = QVBoxLayout(f)
    lay.setContentsMargins(16, 14, 16, 14)
    lay.setSpacing(6)
    return f, lay


def page_scaffold(title: str, subtitle: str) -> tuple[QWidget, QVBoxLayout, QHBoxLayout]:
    page = QWidget()
    outer = QVBoxLayout(page)
    outer.setContentsMargins(28, 24, 28, 12)
    outer.setSpacing(14)
    head = QHBoxLayout()
    titles = QVBoxLayout()
    titles.setSpacing(2)
    titles.addWidget(label(title, "h1"))
    titles.addWidget(label(subtitle, "muted", wrap=True))
    head.addLayout(titles, 1)
    actions = QHBoxLayout()
    actions.setSpacing(8)
    head.addLayout(actions)
    outer.addLayout(head)
    scroll = QScrollArea()
    scroll.setWidgetResizable(True)
    body = QWidget()
    body_lay = QVBoxLayout(body)
    body_lay.setContentsMargins(0, 0, 6, 0)
    body_lay.setSpacing(12)
    scroll.setWidget(body)
    outer.addWidget(scroll, 1)
    return page, body_lay, actions


def clear(layout) -> None:
    while layout.count():
        it = layout.takeAt(0)
        if it.widget():
            it.widget().deleteLater()
        elif it.layout():
            clear(it.layout())


def open_folder(p: Path) -> None:
    p.mkdir(parents=True, exist_ok=True)
    QDesktopServices.openUrl(QUrl.fromLocalFile(str(p)))


def recycle(paths: list[Path]) -> None:
    """Dosyaları Geri Dönüşüm Kutusu'na gönderir (geri alınabilir)."""
    from ctypes import wintypes

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT), ("pFrom", wintypes.LPCWSTR),
                    ("pTo", wintypes.LPCWSTR), ("fFlags", ctypes.c_ushort), ("fAnyOperationsAborted", wintypes.BOOL),
                    ("hNameMappings", ctypes.c_void_p), ("lpszProgressTitle", wintypes.LPCWSTR)]
    src = "\0".join(str(p) for p in paths) + "\0\0"
    op = SHFILEOPSTRUCTW(None, 3, src, None, 0x0040 | 0x0010 | 0x0004 | 0x0400, False, None, None)
    if ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op)) != 0:
        raise OSError("Dosyalar Geri Dönüşüm Kutusu'na taşınamadı.")


def dir_size(p: Path) -> int:
    total = 0
    if p.is_dir():
        for root, _dirs, files in os.walk(p):
            for f in files:
                try:
                    total += os.path.getsize(os.path.join(root, f))
                except OSError:
                    pass
    return total


def show_about(parent: QWidget | None = None) -> None:
    """Uygulamanın ne yaptığını, sürümünü ve geliştiricisini gösterir."""
    QMessageBox.about(parent, "Photo AI hakkında", f"""
<h3 style="margin:0">Photo AI · Model Yöneticisi <span style="font-weight:400;color:#8b8d98">v{__version__}</span></h3>
<p><b>Photo AI</b>, görselleri kendi ekran kartınızda üreten ve düzenleyen katman tabanlı bir fotoğraf düzenleyicidir:
Fooocus (SDXL) ile istemden görsel üretimi, FaceFusion ile yüz değiştirme, arka plan kaldırma ve elle düzenleme araçları.</p>
<p><b>Model Yöneticisi</b> bileşenleri ve modelleri resmi kaynaklarından indirir, kendi dosyalarınızı içe aktarır,
denenmiş güncellemeleri kurar ve eksik ya da bozuk dosyaları tek tıkla onarır.</p>
<p>Geliştirici: <b>Selim Talha Çağlar</b><br>
Kaynak kod: <a href="https://github.com/SelmTalha/PhotoAI">github.com/SelmTalha/PhotoAI</a><br>
Lisans: MIT (indirilen bileşenler kendi lisanslarıyla gelir)</p>
<p style="color:#8b8d98">{COPYRIGHT}. Açık kaynak; MIT Lisansı ile dağıtılır.</p>""")


# ====================================================================== ana pencere
class MainWindow(QMainWindow):
    def __init__(self, layout: Layout, start_tab: str = "overview"):
        super().__init__()
        self.lay = layout
        self.catalog = cat.load(layout)
        self.worker: Worker | None = None
        self.settings_file = layout.manager_data / "settings.json"
        self.settings = {"auto_check": True, "auto_install": False}
        try:
            self.settings.update(json.loads(self.settings_file.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            pass
        self.setWindowTitle(APP_NAME)
        self.resize(1080, 720)
        self.setMinimumSize(900, 600)
        ico = bundled("modelmanager.ico")
        if ico.is_file():
            self.setWindowIcon(QIcon(str(ico)))

        root = QWidget()
        root.setObjectName("root")
        self.setCentralWidget(root)
        v = QVBoxLayout(root)
        v.setContentsMargins(0, 0, 0, 0)
        v.setSpacing(0)
        main = QHBoxLayout()
        main.setSpacing(0)
        v.addLayout(main, 1)

        # --- kenar çubuğu
        side = QFrame()
        side.setObjectName("sidebar")
        side.setFixedWidth(218)
        sl = QVBoxLayout(side)
        sl.setContentsMargins(14, 18, 14, 14)
        sl.setSpacing(4)
        brand = QHBoxLayout()
        logo = QLabel()
        if ico.is_file():
            logo.setPixmap(QIcon(str(ico)).pixmap(30, 30))
        brand.addWidget(logo)
        bt = QVBoxLayout()
        bt.setSpacing(0)
        bt.addWidget(label("Photo AI", "brand"))
        bt.addWidget(label("Model Yöneticisi", "brandSub"))
        brand.addLayout(bt, 1)
        sl.addLayout(brand)
        sl.addSpacing(18)
        self.stack = QStackedWidget()
        self.nav_group = QButtonGroup(self)
        self.pages: dict[str, QWidget] = {}
        self.overview = OverviewPage(self)
        self.models = ModelsPage(self)
        self.importer = ImportPage(self)
        self.updates = UpdatesPage(self)
        self.health = HealthPage(self)
        for key, ch, text, page in (("overview", T.I_HOME, "Genel bakış", self.overview),
                                    ("models", T.I_LIBRARY, "Modeller", self.models),
                                    ("import", T.I_IMPORT, "İçe aktar", self.importer),
                                    ("updates", T.I_SYNC, "Güncellemeler", self.updates),
                                    ("health", T.I_HEALTH, "Sağlık ve onarım", self.health)):
            b = QPushButton(f"  {text}")
            b.setObjectName("nav")
            b.setCheckable(True)
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            b.setIcon(self._glyph_icon(ch))
            b.setIconSize(QSize(18, 18))
            b.clicked.connect(lambda _=False, k=key: self.show_page(k))
            self.nav_group.addButton(b)
            b.setProperty("key", key)
            sl.addWidget(b)
            self.stack.addWidget(page)
            self.pages[key] = page
        sl.addStretch(1)
        self.launch_btn = button("Photo AI'ı aç", "primary", self.launch_photoai)
        sl.addWidget(self.launch_btn)
        foot = label(f"v{__version__} · katalog {self.catalog.get('updated', '?')}", "brandSub")
        foot.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.foot = foot
        sl.addWidget(foot)
        about = button(COPYRIGHT, "link", lambda: show_about(self), "Photo AI hakkında")
        about.setCursor(Qt.CursorShape.PointingHandCursor)
        sl.addWidget(about, 0, Qt.AlignmentFlag.AlignHCenter)
        main.addWidget(side)
        main.addWidget(self.stack, 1)

        # --- alt durum çubuğu ve günlük
        self.log_view = QPlainTextEdit()
        self.log_view.setObjectName("log")
        self.log_view.setReadOnly(True)
        self.log_view.setMaximumBlockCount(5000)
        self.log_view.setFixedHeight(190)
        self.log_view.hide()
        logwrap = QWidget()
        lw = QVBoxLayout(logwrap)
        lw.setContentsMargins(12, 0, 12, 6)
        lw.addWidget(self.log_view)
        v.addWidget(logwrap)
        bar = QFrame()
        bar.setObjectName("statusbar")
        bl = QHBoxLayout(bar)
        bl.setContentsMargins(16, 8, 12, 8)
        self.job_label = label("Hazır", "muted")
        self.job_label.setMinimumWidth(200)
        self.job_label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        self.job_bar = QProgressBar()
        self.job_bar.setFixedWidth(260)
        self.job_bar.setFixedHeight(8)
        self.job_bar.hide()
        self.cancel_btn = button("İptal", "", self.cancel_job)
        self.cancel_btn.hide()
        self.log_btn = button("Günlük", "", self.toggle_log)
        self.log_btn.setIcon(self._glyph_icon(T.I_LOG))
        bl.addWidget(self.job_label, 1)
        bl.addWidget(self.job_bar)
        bl.addWidget(self.cancel_btn)
        bl.addWidget(self.log_btn)
        v.addWidget(bar)

        self.lay.ensure_dirs()
        self.logfile = self.lay.logs / f"model-yoneticisi-{time.strftime('%Y%m%d')}.log"
        self.show_page(start_tab if start_tab in self.pages else "overview")
        self.refresh_all()
        if self.settings.get("auto_check", True):
            QTimer.singleShot(1200, lambda: self.updates.check(auto=True))

    # ---------------------------------------------------------------- genel
    def _glyph_icon(self, ch: str) -> QIcon:
        from PySide6.QtGui import QColor, QPainter, QPixmap
        pm = QPixmap(36, 36)
        pm.fill(Qt.GlobalColor.transparent)
        p = QPainter(pm)
        p.setFont(icon_font(26))
        p.setPen(QColor(T.TEXT))
        p.drawText(pm.rect(), Qt.AlignmentFlag.AlignCenter, ch)
        p.end()
        return QIcon(pm)

    def show_page(self, key: str) -> None:
        self.stack.setCurrentWidget(self.pages[key])
        for b in self.nav_group.buttons():
            b.setChecked(b.property("key") == key)
        if key == "health" and not self.health.scanned:
            self.health.scan()

    def save_settings(self) -> None:
        self.settings_file.parent.mkdir(parents=True, exist_ok=True)
        self.settings_file.write_text(json.dumps(self.settings, indent=2), encoding="utf-8")

    def refresh_all(self) -> None:
        self.overview.refresh()
        self.models.refresh()
        self.foot.setText(f"v{__version__} · katalog {self.catalog.get('updated', '?')}")

    def toggle_log(self) -> None:
        self.log_view.setVisible(not self.log_view.isVisible())

    def append_log(self, line: str) -> None:
        self.log_view.appendPlainText(line)
        self.log_view.moveCursor(QTextCursor.MoveOperation.End)

    def launch_photoai(self) -> None:
        exe = self.lay.root / "PhotoAI.exe"
        if exe.is_file():
            subprocess.Popen([str(exe)], cwd=str(self.lay.root))
        else:
            QMessageBox.information(self, APP_NAME, f"PhotoAI.exe bulunamadı:\n{exe}")

    # ---------------------------------------------------------------- işler
    @property
    def busy(self) -> bool:
        return self.worker is not None and self.worker.isRunning()

    def run_job(self, title: str, steps: list[Step], on_done: Callable[[bool, str], None] | None = None,
                show_log: bool = True) -> bool:
        if self.busy:
            QMessageBox.information(self, APP_NAME, "Başka bir iş sürüyor. Bitmesini bekleyin ya da iptal edin.")
            return False
        self.worker = Worker(steps, self.logfile)
        self.worker.log.connect(self.append_log)
        self.worker.progress.connect(self._on_progress)
        self.worker.done.connect(lambda ok, msg: self._on_done(title, ok, msg, on_done))
        self.job_label.setText(title + "…")
        self.job_bar.setRange(0, 0)
        self.job_bar.show()
        self.cancel_btn.show()
        self.cancel_btn.setEnabled(True)
        if show_log:
            self.log_view.show()
        self.append_log(f"━━ {title} ━━ {time.strftime('%H:%M:%S')}")
        self.worker.start()
        return True

    def _on_progress(self, frac: float, text: str) -> None:
        if frac < 0:
            self.job_bar.setRange(0, 0)
        else:
            self.job_bar.setRange(0, 1000)
            self.job_bar.setValue(int(frac * 1000))
        if text:
            self.job_label.setText(text)

    def _on_done(self, title: str, ok: bool, msg: str, cb) -> None:
        self.job_bar.hide()
        self.cancel_btn.hide()
        self.job_label.setText(f"{title}: {msg}")
        self.append_log(f"━━ {msg}")
        self.catalog = cat.load(self.lay)
        self.refresh_all()
        if cb:
            cb(ok, msg)
        if not ok and msg != "İptal edildi":
            QMessageBox.warning(self, APP_NAME, f"{title}\n\n{msg}\n\nAyrıntılar günlükte ve şu dosyada:\n{self.logfile}")

    def cancel_job(self) -> None:
        if self.worker:
            self.worker.cancel()
            self.cancel_btn.setEnabled(False)
            self.job_label.setText("İptal ediliyor… (indirilen kısım saklanır, sonra kaldığı yerden sürer)")

    def closeEvent(self, event) -> None:
        if self.busy:
            r = QMessageBox.question(self, APP_NAME, "Bir iş sürüyor. İptal edip çıkılsın mı?\n"
                                     "Yarım kalan indirmeler sonra kaldığı yerden sürer.")
            if r != QMessageBox.StandardButton.Yes:
                event.ignore()
                return
            self.worker.cancel()
            self.worker.wait(15000)
        event.accept()


# ====================================================================== Genel bakış
class OverviewPage(QWidget):
    ICONS = {"fooocus": "\uE91B", "facefusion": "\uE77B", "node": "\uE943", "ffmpeg": "\uE714", "python": "\uE943"}

    def __init__(self, win: MainWindow):
        super().__init__()
        self.win = win
        page, self.body, actions = page_scaffold("Genel bakış", "Photo AI'ın motorları, çalışma zamanları ve modelleri.")
        actions.addWidget(button("Klasörü aç", "", lambda: open_folder(win.lay.root)))
        actions.addWidget(button("Yenile", "", win.refresh_all))
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(page)

    def refresh(self) -> None:
        clear(self.body)
        lay, catalog = self.win.lay, self.win.catalog
        grid = QGridLayout()
        grid.setSpacing(12)
        for i, st in enumerate(comp.statuses(lay, catalog)):
            f, v = card()
            top = QHBoxLayout()
            top.addWidget(glyph(self.ICONS.get(st.key, T.I_INFO), T.ACCENT, 20))
            top.addWidget(label(st.name, "h2"), 1)
            if not st.installed:
                top.addWidget(chip("Kurulu değil", T.ERR if st.key == "fooocus" else T.WARN))
            elif st.outdated:
                top.addWidget(chip("Güncelleme var", T.ACCENT2))
            else:
                top.addWidget(chip("Hazır", T.OK))
            v.addLayout(top)
            ver = st.version or "—"
            if st.wanted and st.installed and st.version != st.wanted:
                ver += f"  (denenmiş: {st.wanted})"
            v.addWidget(label(f"Sürüm: {ver}", "muted"))
            d = label(st.detail, "muted", wrap=True)
            d.setStyleSheet("font-size: 8.5pt;")
            v.addWidget(d)
            row = QHBoxLayout()
            row.addStretch(1)
            if not st.installed or st.outdated:
                row.addWidget(button("Güncelle" if st.outdated else "Kur", "primary",
                                     lambda _=False, k=st.key: self.install(k)))
            if st.installed and st.key in ("fooocus", "facefusion"):
                row.addWidget(button("Klasör", "", lambda _=False, k=st.key: open_folder(
                    lay.fooocus if k == "fooocus" else lay.facefusion)))
            v.addLayout(row)
            grid.addWidget(f, i // 2, i % 2)
        self.body.addLayout(grid)

        # modeller özeti
        f, v = card()
        top = QHBoxLayout()
        top.addWidget(glyph(T.I_LIBRARY, T.ACCENT2, 20))
        top.addWidget(label("Modeller", "h2"), 1)
        top.addWidget(button("Model indir", "", lambda: self.win.show_page("models")))
        top.addWidget(button("Kendi modelini ekle", "", lambda: self.win.show_page("import")))
        v.addLayout(top)
        counts = []
        for title, d, pat in (("SDXL modeli", lay.sdxl / "checkpoints", "*.safetensors"),
                              ("SDXL LoRA", lay.sdxl / "loras", "*.safetensors"),
                              ("embedding", lay.sdxl / "embeddings", "*.safetensors"),
                              ("FLUX LoRA", lay.flux / "loras", "*.safetensors"),
                              ("FaceFusion modeli", lay.ff_models, "*.onnx")):
            n = len(list(d.glob(pat))) if d.is_dir() else 0
            counts.append(f"<b>{n}</b> {title}")
        v.addWidget(label(" · ".join(counts)))
        v.addWidget(label(f"Toplam model alanı: {human(dir_size(lay.models))} · Diskte boş: "
                          f"{human(comp.free_space(lay.root))} · Konum: {lay.models}", "muted", wrap=True))
        self.body.addWidget(f)
        self.body.addStretch(1)

    def install(self, key: str) -> None:
        lay, c = self.win.lay, self.win.catalog
        fn = {"fooocus": lambda ctx: comp.install_fooocus(ctx, lay, c),
              "facefusion": lambda ctx: comp.install_facefusion(ctx, lay, c),
              "node": lambda ctx: comp.install_node(ctx, lay, c, force=True),
              "ffmpeg": lambda ctx: comp.install_ffmpeg(ctx, lay, c),
              "python": lambda ctx: comp.install_python(ctx, lay, c, force=True)}[key]
        self.win.run_job(f"{key} kurulumu", [(key, fn)])


# ====================================================================== Modeller
class ModelsPage(QWidget):
    GROUPS = (("default", "Varsayılan model", "Kurulumda gelen, Photo AI'ın hemen görsel üretmesini sağlayan model."),
              ("standard_loras", "Standart LoRA'lar", "Fooocus'un hız modları (Extreme Speed, Lightning, Hyper-SD) ve kontrast LoRA'sı."),
              ("vision", "Görselden istem: gelişmiş betimleme (isteğe bağlı)", "Kurarsanız pozu, kompozisyonu ve kişileri "
               "cümlelerle anlatır. Kurmazsanız temel analiz çalışmaya devam eder. Birini seçmeniz yeterlidir."),
              ("extra", "Ek modeller", "Resmi kaynaklarından indirilebilen diğer modeller."))

    def __init__(self, win: MainWindow):
        super().__init__()
        self.win = win
        page, self.body, actions = page_scaffold("Modeller", "Katalogdaki modelleri indirin ya da yüklü dosyalarınızı yönetin. "
                                                 "Her dosya resmi kaynağından iner ve SHA256 ile doğrulanır.")
        actions.addWidget(button("Klasörü aç", "", lambda: open_folder(win.lay.models)))
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(page)

    def refresh(self) -> None:
        clear(self.body)
        lay, c = self.win.lay, self.win.catalog
        for group, title, desc in self.GROUPS:
            items = cat.models_in_group(c, group)
            if not items:
                continue
            self.body.addWidget(label(title, "h2"))
            self.body.addWidget(label(desc, "muted", wrap=True))
            self._advised = ""
            if group == "vision":
                self._advised, why = comp.vision_advice()
                self.body.addWidget(label(why, "muted", wrap=True))
            for it in items:
                self.body.addWidget(self._row(it))
            if group == "standard_loras":
                missing = [it for it in items if not comp.model_installed(lay, it)]
                if missing:
                    b = button(f"Eksik {len(missing)} LoRA'yı indir", "", lambda _=False, m=missing: self.download(m))
                    h = QHBoxLayout()
                    h.addStretch(1)
                    h.addWidget(b)
                    self.body.addLayout(h)
            self.body.addSpacing(6)

        # URL'den indir
        self.body.addWidget(label("Bağlantıdan indir", "h2"))
        f, v = card()
        v.addWidget(label("Hugging Face ya da başka bir resmi kaynaktaki dosyanın doğrudan indirme bağlantısını yapıştırın. "
                          "Tür, iner inmez içeriğinden anlaşılır ve doğru klasöre konur.", "muted", wrap=True))
        row = QHBoxLayout()
        self.url_edit = QLineEdit()
        self.url_edit.setPlaceholderText("https://huggingface.co/…/resolve/main/model.safetensors")
        row.addWidget(self.url_edit, 1)
        row.addWidget(button("İndir", "primary", self.download_url))
        v.addLayout(row)
        self.body.addWidget(f)

        # yüklü dosyalar
        self.body.addWidget(label("Yüklü dosyalar", "h2"))
        table = QTableWidget(0, 4)
        table.setHorizontalHeaderLabels(["Dosya", "Tür", "Boyut", "Klasör"])
        table.verticalHeader().hide()
        table.setAlternatingRowColors(True)
        table.setEditTriggers(QAbstractItemView.EditTrigger.NoEditTriggers)
        table.setSelectionBehavior(QAbstractItemView.SelectionBehavior.SelectRows)
        table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        for col in (1, 2, 3):
            table.horizontalHeader().setSectionResizeMode(col, QHeaderView.ResizeMode.ResizeToContents)
        files = []
        for kind, d, pats in (("SDXL modeli", lay.sdxl / "checkpoints", ("*.safetensors", "*.ckpt")),
                              ("SDXL LoRA", lay.sdxl / "loras", ("*.safetensors",)),
                              ("Embedding", lay.sdxl / "embeddings", ("*.safetensors", "*.pt")),
                              ("VAE", lay.sdxl / "vae", ("*.safetensors",)),
                              ("FLUX modeli", lay.flux, ("*.gguf", "*.safetensors")),
                              ("FLUX LoRA", lay.flux / "loras", ("*.safetensors",)),
                              ("Uyumsuz", lay.incompatible, ("*",))):
            if d.is_dir():
                for pat in pats:
                    files += [(kind, p) for p in sorted(d.glob(pat)) if p.is_file()]
        table.setRowCount(len(files))
        self.files = [p for _, p in files]
        for r, (kind, p) in enumerate(files):
            for col, text in enumerate((p.name, kind, human(p.stat().st_size), str(p.parent.relative_to(lay.root)))):
                it = QTableWidgetItem(text)
                if col == 2:
                    it.setTextAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
                table.setItem(r, col, it)
        table.setMinimumHeight(min(420, 40 + 30 * max(3, len(files))))
        self.table = table
        self.body.addWidget(table)
        row = QHBoxLayout()
        row.addWidget(label(f"{len(files)} dosya", "muted"), 1)
        row.addWidget(button("Klasörünü aç", "", self.open_selected))
        row.addWidget(button("Sil", "danger", self.delete_selected, "Geri Dönüşüm Kutusu'na gönderir"))
        self.body.addLayout(row)
        self.body.addStretch(1)

    def _row(self, it: dict) -> QFrame:
        lay = self.win.lay
        f, v = card()
        h = QHBoxLayout()
        h.addWidget(glyph(T.I_LIBRARY if it["kind"] == "checkpoint" else "\uE771", T.ACCENT, 18))
        texts = QVBoxLayout()
        texts.setSpacing(1)
        texts.addWidget(label(it["name"], "h2"))
        d = label(f"{it.get('desc', '')}  ·  {human(it.get('size', 0))}  ·  {it.get('source', '')}", "muted", wrap=True)
        d.setStyleSheet("font-size: 8.5pt;")
        texts.addWidget(d)
        h.addLayout(texts, 1)
        installed = comp.model_installed(lay, it)
        p = cat.model_path(lay, it)
        if it["id"] == getattr(self, "_advised", ""):
            h.addWidget(chip("Önerilen", T.ACCENT2))
        if installed:
            h.addWidget(chip("Kurulu", T.OK))
            h.addWidget(button("Sil", "danger", lambda _=False, p=p: self._recycle([p])))
        elif p.is_file():
            h.addWidget(chip("Farklı sürüm", T.WARN))
            h.addWidget(button("Resmi sürümü indir", "", lambda _=False, it=it: self.download([it], replace=True)))
        else:
            part = p.with_name(p.name + ".part")
            if part.is_file():
                h.addWidget(chip(f"Yarım: {human(part.stat().st_size)}", T.ACCENT2))
            h.addWidget(button("Sürdür" if part.is_file() else "İndir", "primary",
                               lambda _=False, it=it: self.download([it])))
        v.addLayout(h)
        return f

    def download(self, items: list[dict], replace: bool = False) -> None:
        lay, c = self.win.lay, self.win.catalog
        steps = []
        for it in items:
            def fn(ctx, it=it):
                if replace:
                    cat.model_path(lay, it).unlink(missing_ok=True)
                ctx.log(f"▸ {it['name']}")
                comp.download_model(ctx, lay, c, it)
            steps.append((it["name"], fn))
        self.win.run_job("Model indirme", steps)

    def download_url(self) -> None:
        url = self.url_edit.text().strip()
        if not url.lower().startswith(("https://", "http://")):
            QMessageBox.information(self, APP_NAME, "Geçerli bir http(s) bağlantısı yapıştırın.")
            return
        lay = self.win.lay

        def fn(ctx: Ctx):
            from urllib.parse import unquote, urlparse
            name = unquote(Path(urlparse(url).path).name) or "model.safetensors"
            name = _filename_from_headers(url) or name
            tmp = lay.models / "_indiriliyor" / name
            download(ctx, url, tmp, label=name)
            det = classify(tmp)
            dest_dir = target_dir(lay, det.target)
            if dest_dir is None:
                dest_dir = lay.models / "_indirilen"
                ctx.log(f"  ! Tür anlaşılamadı ({det.note}); dosya {dest_dir} klasörüne kondu, "
                        "İçe aktar sekmesinden türünü seçerek taşıyabilirsiniz.")
            dest_dir.mkdir(parents=True, exist_ok=True)
            final = dest_dir / name
            os.replace(tmp, final)
            ctx.log(f"  ✓ {name}: {det.label} → {dest_dir}")
            try:
                tmp.parent.rmdir()
            except OSError:
                pass
        self.win.run_job("Bağlantıdan indirme", [(url, fn)])

    def _selected(self) -> list[Path]:
        rows = sorted({i.row() for i in self.table.selectedIndexes()})
        return [self.files[r] for r in rows]

    def open_selected(self) -> None:
        sel = self._selected()
        if sel:
            subprocess.Popen(["explorer", "/select,", str(sel[0])])

    def delete_selected(self) -> None:
        self._recycle(self._selected())

    def _recycle(self, paths: list[Path]) -> None:
        if not paths:
            return
        names = "\n".join(p.name for p in paths[:8]) + ("\n…" if len(paths) > 8 else "")
        r = QMessageBox.question(self, APP_NAME, f"Şu dosyalar Geri Dönüşüm Kutusu'na gönderilsin mi?\n\n{names}")
        if r == QMessageBox.StandardButton.Yes:
            try:
                recycle(paths)
            except OSError as exc:
                QMessageBox.warning(self, APP_NAME, str(exc))
            self.win.refresh_all()


def _filename_from_headers(url: str) -> str:
    import re
    import urllib.request
    from .jobs import USER_AGENT
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Range": "bytes=0-0"})
        with urllib.request.urlopen(req, timeout=20) as r:
            cd = r.headers.get("Content-Disposition", "")
        m = re.search(r"filename\*=UTF-8''([^;]+)", cd) or re.search(r'filename="?([^";]+)"?', cd)
        if m:
            from urllib.parse import unquote
            return Path(unquote(m.group(1))).name
    except Exception:
        pass
    return ""


# ====================================================================== İçe aktar
class DropZone(QFrame):
    dropped = Signal(list)

    def __init__(self):
        super().__init__()
        self.setObjectName("dropzone")
        self.setAcceptDrops(True)
        self.setMinimumHeight(150)
        v = QVBoxLayout(self)
        v.setAlignment(Qt.AlignmentFlag.AlignCenter)
        g = glyph(T.I_IMPORT, T.ACCENT, 34)
        g.setFixedWidth(60)
        v.addWidget(g, 0, Qt.AlignmentFlag.AlignHCenter)
        v.addWidget(label("Model dosyalarını ya da klasörleri buraya sürükleyin", "h2"), 0, Qt.AlignmentFlag.AlignHCenter)
        v.addWidget(label(".safetensors · .gguf · .onnx · .ckpt · .pt · .pth · .bin", "muted"), 0, Qt.AlignmentFlag.AlignHCenter)

    def _hover(self, on: bool) -> None:
        self.setProperty("hover", "true" if on else "false")
        self.style().unpolish(self)
        self.style().polish(self)

    def dragEnterEvent(self, e) -> None:
        if e.mimeData().hasUrls():
            e.acceptProposedAction()
            self._hover(True)

    def dragLeaveEvent(self, e) -> None:
        self._hover(False)

    def dropEvent(self, e) -> None:
        self._hover(False)
        paths = [Path(u.toLocalFile()) for u in e.mimeData().urls() if u.isLocalFile()]
        if paths:
            self.dropped.emit(paths)


class ImportPage(QWidget):
    def __init__(self, win: MainWindow):
        super().__init__()
        self.win = win
        self.rows: list[tuple[Path, QComboBox]] = []
        page, body, actions = page_scaffold("İçe aktar", "Kendi modellerinizi ve LoRA'larınızı ekleyin. Tür dosyanın "
                                            "içinden anlaşılır (SDXL / FLUX / SD 1.5, model / LoRA / embedding / VAE); "
                                            "gerekirse değiştirebilirsiniz.")
        actions.addWidget(button("Dosya seç…", "", self.pick_files))
        actions.addWidget(button("Klasör seç…", "", self.pick_folder))
        self.zone = DropZone()
        self.zone.dropped.connect(self.add_paths)
        body.addWidget(self.zone)
        self.table = QTableWidget(0, 4)
        self.table.setHorizontalHeaderLabels(["Dosya", "Hedef", "Algılanan", "Boyut"])
        self.table.verticalHeader().hide()
        self.table.setEditTriggers(QAbstractItemView.EditTrigger.NoEditTriggers)
        self.table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeMode.Stretch)
        self.table.horizontalHeader().setSectionResizeMode(1, QHeaderView.ResizeMode.ResizeToContents)
        self.table.horizontalHeader().setSectionResizeMode(2, QHeaderView.ResizeMode.Stretch)
        self.table.horizontalHeader().setSectionResizeMode(3, QHeaderView.ResizeMode.ResizeToContents)
        self.table.setMinimumHeight(220)
        body.addWidget(self.table, 1)
        row = QHBoxLayout()
        self.copy_rb = QRadioButton("Kopyala (asıl dosya yerinde kalır)")
        self.move_rb = QRadioButton("Taşı")
        self.copy_rb.setChecked(True)
        row.addWidget(self.copy_rb)
        row.addWidget(self.move_rb)
        row.addStretch(1)
        row.addWidget(button("Listeyi temizle", "", self.clear_rows))
        self.import_btn = button("İçe aktar", "primary", self.do_import)
        row.addWidget(self.import_btn)
        body.addLayout(row)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(page)

    def pick_files(self) -> None:
        files, _ = QFileDialog.getOpenFileNames(self, "Model dosyaları", "",
                                                "Modeller (*.safetensors *.gguf *.onnx *.ckpt *.pt *.pth *.bin *.sft);;Tümü (*)")
        self.add_paths([Path(f) for f in files])

    def pick_folder(self) -> None:
        d = QFileDialog.getExistingDirectory(self, "Modellerin olduğu klasör")
        if d:
            self.add_paths([Path(d)])

    def clear_rows(self) -> None:
        self.rows.clear()
        self.table.setRowCount(0)

    def add_paths(self, paths: list[Path]) -> None:
        QApplication.setOverrideCursor(Qt.CursorShape.WaitCursor)
        try:
            files = scan_sources(paths)
            known = {str(p).lower() for p, _ in self.rows}
            models_root = str(self.win.lay.models).lower()
            for f in files:
                if str(f).lower() in known:
                    continue
                det = classify(f)
                r = self.table.rowCount()
                self.table.insertRow(r)
                self.table.setItem(r, 0, QTableWidgetItem(f.name))
                self.table.item(r, 0).setToolTip(str(f))
                combo = QComboBox()
                for key, (lab, _fn) in TARGETS.items():
                    combo.addItem(lab, key)
                combo.setCurrentIndex(list(TARGETS).index(det.target))
                self.table.setCellWidget(r, 1, combo)
                note = det.note + ("  (zaten Photo AI klasöründe)" if str(f).lower().startswith(models_root) else "")
                it = QTableWidgetItem(note)
                it.setForeground(Qt.GlobalColor.yellow if det.target in ("incompatible", "unknown") else Qt.GlobalColor.lightGray)
                self.table.setItem(r, 2, it)
                self.table.setItem(r, 3, QTableWidgetItem(human(f.stat().st_size)))
                self.rows.append((f, combo))
            if not files:
                QMessageBox.information(self, APP_NAME, "Model dosyası bulunamadı.")
        finally:
            QApplication.restoreOverrideCursor()

    def do_import(self) -> None:
        lay = self.win.lay
        plan = []
        skipped = 0
        for f, combo in self.rows:
            key = combo.currentData()
            if key in ("unknown", "incompatible"):
                skipped += 1
                continue
            plan.append((f, target_dir(lay, key)))
        if not plan:
            QMessageBox.information(self, APP_NAME, "Aktarılacak dosya yok. 'Bilinmiyor' ya da 'Uyumsuz' satırlar için "
                                    "bir hedef seçin.")
            return
        move = self.move_rb.isChecked()

        def fn(ctx: Ctx):
            for i, (src, dest_dir) in enumerate(plan):
                ctx.check()
                dest_dir.mkdir(parents=True, exist_ok=True)
                dest = dest_dir / src.name
                if dest.exists() and dest.resolve() == src.resolve():
                    ctx.log(f"  • {src.name} zaten yerinde")
                    continue
                if dest.exists():
                    ctx.log(f"  • {src.name}: hedefte aynı adlı dosya var, atlandı")
                    continue
                ctx.log(f"  {'Taşınıyor' if move else 'Kopyalanıyor'}: {src.name} → {dest_dir}")
                if move:
                    try:
                        os.replace(src, dest)
                        continue
                    except OSError:
                        pass  # farklı disk: kopyala + sil
                _copy(ctx, src, dest, f"{i + 1}/{len(plan)} {src.name}")
                if move:
                    src.unlink()
            ctx.log(f"  ✓ {len(plan)} dosya içe aktarıldı" + (f", {skipped} atlandı" if skipped else ""))

        def done(ok, _msg):
            if ok:
                self.clear_rows()
        self.win.run_job("İçe aktarma", [("İçe aktar", fn)], done)


def _copy(ctx: Ctx, src: Path, dest: Path, text: str) -> None:
    part = dest.with_name(dest.name + ".part")
    total = src.stat().st_size or 1
    done = 0
    try:
        with open(src, "rb") as a, open(part, "wb") as b:
            while True:
                ctx.check()
                block = a.read(8 << 20)
                if not block:
                    break
                b.write(block)
                done += len(block)
                ctx.progress(done / total, f"{text}: {human(done)} / {human(total)}")
        os.replace(part, dest)
    except BaseException:
        part.unlink(missing_ok=True)
        raise


# ====================================================================== Güncellemeler
class UpdatesPage(QWidget):
    def __init__(self, win: MainWindow):
        super().__init__()
        self.win = win
        self.found: list[comp.Update] = []
        page, self.body, actions = page_scaffold(
            "Güncellemeler", "Fooocus, FaceFusion, çalışma zamanları ve modeller için Photo AI ile denenmiş sürümler. "
            "Katalog GitHub'dan yenilenir; denenmemiş en yeni sürümler ayrıca işaretlenir.")
        actions.addWidget(button("Şimdi denetle", "", lambda: self.check(auto=False)))
        self.apply_btn = button("Seçilenleri güncelle", "primary", self.apply_selected)
        actions.addWidget(self.apply_btn)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(page)
        self.render(None)

    def render(self, ups: list[comp.Update] | None, note: str = "") -> None:
        clear(self.body)
        f, v = card()
        v.addWidget(label("Otomatik güncelleme", "h2"))
        a = QCheckBox("Açılışta güncellemeleri denetle")
        a.setChecked(self.win.settings.get("auto_check", True))
        a.toggled.connect(lambda on: (self.win.settings.__setitem__("auto_check", on), self.win.save_settings()))
        b = QCheckBox("Denenmiş güncellemeleri sormadan kur (denenmemiş sürümler ve model değişiklikleri her zaman sorulur)")
        b.setChecked(self.win.settings.get("auto_install", False))
        b.toggled.connect(lambda on: (self.win.settings.__setitem__("auto_install", on), self.win.save_settings()))
        v.addWidget(a)
        v.addWidget(b)
        self.body.addWidget(f)
        self.checks: list[tuple[QCheckBox, comp.Update]] = []
        if ups is None:
            self.body.addWidget(label("Henüz denetlenmedi.", "muted"))
        elif not ups:
            h = QHBoxLayout()
            h.addWidget(glyph(T.I_OK, T.OK, 18))
            h.addWidget(label("Her şey güncel. " + note), 1)
            self.body.addLayout(h)
        else:
            if note:
                self.body.addWidget(label(note, "muted"))
            for up in ups:
                f, v = card()
                h = QHBoxLayout()
                cb = QCheckBox()
                cb.setChecked(not up.experimental)
                h.addWidget(cb)
                t = QVBoxLayout()
                t.setSpacing(1)
                t.addWidget(label(up.name, "h2"))
                t.addWidget(label(f"{up.current or '—'}  →  {up.available}   ·   {up.note}", "muted", wrap=True))
                h.addLayout(t, 1)
                h.addWidget(chip("Deneysel" if up.experimental else ("Elle" if not up.auto else "Önerilen"),
                                 T.WARN if up.experimental else T.ACCENT))
                v.addLayout(h)
                self.body.addWidget(f)
                self.checks.append((cb, up))
        self.body.addStretch(1)
        self.apply_btn.setEnabled(bool(ups))

    def check(self, auto: bool) -> None:
        lay = self.win.lay
        result: dict = {}

        def fn(ctx: Ctx):
            ctx.log("▸ Katalog yenileniyor")
            c, changed = cat.refresh(lay)
            result["changed"] = changed
            ctx.log("  ✓ Yeni katalog indirildi" if changed else "  • Katalog güncel")
            ctx.log("▸ Sürümler denetleniyor")
            result["ups"] = comp.check_updates(lay, c)
            for u in result["ups"]:
                ctx.log(f"  ↑ {u.name}: {u.current} → {u.available}")

        def done(ok, _msg):
            if not ok:
                return
            ups = result.get("ups", [])
            note = f"Son denetim: {time.strftime('%H:%M')}" + (" · yeni katalog alındı" if result.get("changed") else "")
            self.render(ups, note)
            if auto and ups:
                autos = [u for u in ups if u.auto and not u.experimental]
                if self.win.settings.get("auto_install") and autos:
                    self._apply(autos)
                elif autos or ups:
                    self.win.job_label.setText(f"{len(ups)} güncelleme var — Güncellemeler sekmesine bakın")
        self.win.run_job("Güncelleme denetimi", [("Denetle", fn)], done, show_log=not auto)

    def apply_selected(self) -> None:
        sel = [u for cb, u in self.checks if cb.isChecked()]
        if any(u.experimental for u in sel):
            r = QMessageBox.question(self, APP_NAME, "Seçimde Photo AI ile henüz denenmemiş bir sürüm var. "
                                     "Sorun çıkarsa Sağlık sekmesinden denenmiş sürüme dönebilirsiniz.\n\nDevam edilsin mi?")
            if r != QMessageBox.StandardButton.Yes:
                return
        if sel:
            self._apply(sel)

    def _apply(self, ups: list[comp.Update]) -> None:
        lay, c = self.win.lay, self.win.catalog
        steps = [(u.name, lambda ctx, u=u: (ctx.log(f"▸ {u.name} → {u.available}"), comp.apply_update(ctx, lay, c, u)))
                 for u in ups]
        self.win.run_job("Güncelleme", steps, lambda ok, m: self.render([] if ok else None, "Güncellemeler kuruldu." if ok else ""))


# ====================================================================== Sağlık
class HealthPage(QWidget):
    COLORS = {"error": (T.I_ERR, T.ERR), "warn": (T.I_WARN, T.WARN), "info": (T.I_INFO, T.MUTED)}

    def __init__(self, win: MainWindow):
        super().__init__()
        self.win = win
        self.scanned = False
        self.issues: list[doctor.Issue] = []
        page, self.body, actions = page_scaffold(
            "Sağlık ve onarım", "Eksik dosyaları, yanlış klasördeki modelleri, uyumsuz modelleri ve sürüm "
            "uyumsuzluklarını bulur; tek tıkla düzeltir.")
        actions.addWidget(button("Yeniden tara", "", self.scan))
        self.fix_btn = button("Tümünü düzelt", "primary", self.fix_all)
        actions.addWidget(self.fix_btn)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(page)

    def scan(self) -> None:
        self.scanned = True
        holder: dict = {}

        def fn(ctx: Ctx):
            ctx.log("▸ Sağlık taraması")
            holder["issues"] = doctor.scan(self.win.lay, self.win.catalog)
            for i in holder["issues"]:
                ctx.log(f"  {i.severity:5} {i.title}")
        self.win.run_job("Sağlık taraması", [("Tara", fn)], lambda ok, m: self.render(holder.get("issues", [])),
                         show_log=False)

    def render(self, issues: list[doctor.Issue]) -> None:
        self.issues = issues
        clear(self.body)
        fixable = [i for i in issues if i.fix]
        self.fix_btn.setEnabled(bool(fixable))
        serious = [i for i in issues if i.severity != "info"]
        f, v = card()
        h = QHBoxLayout()
        if not serious:
            h.addWidget(glyph(T.I_OK, T.OK, 22))
            h.addWidget(label("Sorun bulunmadı. Photo AI kullanıma hazır.", "h2"), 1)
        else:
            errs = sum(1 for i in issues if i.severity == "error")
            h.addWidget(glyph(T.I_ERR if errs else T.I_WARN, T.ERR if errs else T.WARN, 22))
            h.addWidget(label(f"{errs} hata, {len(serious) - errs} uyarı · {len(fixable)} tanesi otomatik düzeltilebilir", "h2"), 1)
        v.addLayout(h)
        self.body.addWidget(f)
        order = {"error": 0, "warn": 1, "info": 2}
        for i in sorted(issues, key=lambda x: order[x.severity]):
            f, v = card()
            h = QHBoxLayout()
            ch, col = self.COLORS[i.severity]
            h.addWidget(glyph(ch, col, 18))
            t = QVBoxLayout()
            t.setSpacing(1)
            t.addWidget(label(i.title, "h2"))
            if i.detail:
                t.addWidget(label(i.detail, "muted", wrap=True))
            h.addLayout(t, 1)
            if i.fix:
                h.addWidget(button(i.fix_label or "Düzelt", "", lambda _=False, i=i: self.fix([i])))
            v.addLayout(h)
            self.body.addWidget(f)
        self.body.addStretch(1)

    def fix(self, issues: list[doctor.Issue]) -> None:
        self.win.run_job("Onarım", [("Düzelt", lambda ctx: doctor.fix_all(ctx, issues))], lambda ok, m: self.scan())

    def fix_all(self) -> None:
        self.fix([i for i in self.issues if i.fix])


# ====================================================================== Kurulum penceresi (Setup sihirbazından)
class SetupWindow(QMainWindow):
    STATE = {"pending": ("\uEA3A", T.MUTED), "running": ("\uE895", T.ACCENT), "done": (T.I_OK, T.OK),
             "failed": (T.I_ERR, T.ERR), "cancelled": ("\uE711", T.WARN), "skipped": ("\uE711", T.MUTED)}

    def __init__(self, layout: Layout, components: list[str], autoclose: bool = False):
        super().__init__()
        self.autoclose = autoclose
        self.lay = layout
        self.catalog = cat.load(layout)
        self.finished_ok: bool | None = None
        self.setWindowTitle("Photo AI kuruluyor")
        self.resize(860, 640)
        ico = bundled("modelmanager.ico")
        if ico.is_file():
            self.setWindowIcon(QIcon(str(ico)))
        root = QWidget()
        root.setObjectName("root")
        self.setCentralWidget(root)
        v = QVBoxLayout(root)
        v.setContentsMargins(28, 22, 28, 18)
        v.setSpacing(12)
        v.addWidget(label("Photo AI bileşenleri kuruluyor", "h1"))
        v.addWidget(label("Seçtiğiniz bileşenler resmi kaynaklarından indirilip kuruluyor. Toplam boyut büyük olduğu "
                          "için bu işlem internet hızınıza göre uzun sürebilir. İstediğiniz an durdurabilirsiniz; pencereyi "
                          "kapatsanız da Photo AI ya da Model Yöneticisi bir sonraki açılışta kurulumu kaldığı yerden sürdürür.", "muted", wrap=True))
        body = QHBoxLayout()
        body.setSpacing(16)
        steps_card, sv = card()
        steps_card.setFixedWidth(290)
        sv.addWidget(label("Adımlar", "h2"))
        self.steps = comp.setup_plan(layout, self.catalog, components)
        self.step_widgets = []
        for title, _ in self.steps:
            h = QHBoxLayout()
            g = glyph(self.STATE["pending"][0], T.MUTED, 15)
            t = label(title)
            t.setWordWrap(True)
            h.addWidget(g)
            h.addWidget(t, 1)
            sv.addLayout(h)
            self.step_widgets.append((g, t))
        sv.addStretch(1)
        body.addWidget(steps_card)
        right = QVBoxLayout()
        self.overall = QProgressBar()
        self.overall.setRange(0, len(self.steps))
        self.overall.setFixedHeight(8)
        self.overall_label = label("Başlıyor…", "h2")
        self.cur = QProgressBar()
        self.cur.setFixedHeight(8)
        self.cur_label = label("", "muted")
        self.cur_label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        right.addWidget(self.overall_label)
        right.addWidget(self.overall)
        right.addSpacing(4)
        right.addWidget(self.cur_label)
        right.addWidget(self.cur)
        self.log = QPlainTextEdit()
        self.log.setObjectName("log")
        self.log.setReadOnly(True)
        self.log.setMaximumBlockCount(8000)
        right.addWidget(self.log, 1)
        body.addLayout(right, 1)
        v.addLayout(body, 1)
        foot = QHBoxLayout()
        self.logfile = layout.logs / f"kurulum-{time.strftime('%Y%m%d-%H%M%S')}.log"
        foot.addWidget(button("Günlük dosyası", "link", lambda: open_folder(layout.logs)))
        foot.addWidget(button(COPYRIGHT, "link", lambda: show_about(self), "Photo AI hakkında"))
        foot.addStretch(1)
        self.cancel_btn = button("İptal", "", self.cancel)
        self.pause_btn = button("Durdur", "", self.toggle_pause)
        self.close_btn = button("Bitir", "primary", self.close)
        self.close_btn.hide()
        foot.addWidget(self.pause_btn)
        foot.addWidget(self.cancel_btn)
        foot.addWidget(self.close_btn)
        v.addLayout(foot)
        layout.ensure_dirs()
        self.components = components
        self._write_pending()
        self.started = time.monotonic()
        self.worker = Worker(self.steps, self.logfile, stop_on_error=False)
        self.worker.log.connect(self._log)
        self.worker.progress.connect(self._progress)
        self.worker.step.connect(self._step)
        self.worker.done.connect(self._done)
        self._log(f"Photo AI kurulumu · {time.strftime('%Y-%m-%d %H:%M')} · {layout.root}")
        self._log("Bileşenler: " + (", ".join(components) or "yalnızca uygulama"))
        QTimer.singleShot(300, self.worker.start)

    def _log(self, line: str) -> None:
        self.log.appendPlainText(line)
        self.log.moveCursor(QTextCursor.MoveOperation.End)

    def _progress(self, frac: float, text: str) -> None:
        if frac < 0:
            self.cur.setRange(0, 0)
        else:
            self.cur.setRange(0, 1000)
            self.cur.setValue(int(frac * 1000))
        if text:
            self.cur_label.setText(text)

    def _step(self, i: int, state: str) -> None:
        g, t = self.step_widgets[i]
        ch, col = self.STATE[state]
        g.setText(ch)
        g.setStyleSheet(f"color:{col}; " + g.property("glyphStyle"))
        t.setStyleSheet("font-weight:600;" if state == "running" else ("color:%s;" % T.MUTED if state == "skipped" else ""))
        if state == "running":
            self.overall_label.setText(f"{i + 1}/{len(self.steps)} · {self.steps[i][0]}")
        if state in ("done", "failed", "skipped", "cancelled"):
            self.overall.setValue(i + 1)

    def _done(self, ok: bool, msg: str) -> None:
        self.finished_ok = ok
        mins = int((time.monotonic() - self.started) // 60)
        self.cur.setRange(0, 1)
        self.cur.setValue(1 if ok else 0)
        if ok:
            self.overall_label.setText(f"Kurulum tamamlandı ({mins} dk). Photo AI kullanıma hazır.")
            self.cur_label.setText("Masaüstündeki Photo AI kısayoluyla açabilirsiniz.")
        else:
            self.overall_label.setText(f"Kurulum tamamlanamadı: {msg}")
            self.cur_label.setText("Eksikleri 'PhotoAI Model Yöneticisi' > Sağlık ve onarım bölümünden tamamlayabilirsiniz.")
        self._log(f"━━ {msg} ({mins} dk)")
        if self.worker.ctx.cancelled:
            self._log("Kaldığı yerden sürdürmek için Photo AI'ı ya da Model Yöneticisi'ni yeniden açmanız yeterli.")
        else:
            # tamamlandı (eksik kalanlar Sağlık bölümünden onarılır): sürdürme kaydı silinir
            self.lay.pending_setup.unlink(missing_ok=True)
        self.pause_btn.hide()
        self.cancel_btn.hide()
        self.close_btn.show()
        if self.autoclose:
            QTimer.singleShot(3000, self.close)

    def _write_pending(self) -> None:
        try:
            self.lay.pending_setup.parent.mkdir(parents=True, exist_ok=True)
            self.lay.pending_setup.write_text(json.dumps({"components": self.components,
                                                          "started": time.strftime("%Y-%m-%d %H:%M")}), encoding="utf-8")
        except OSError:
            pass

    def toggle_pause(self) -> None:
        if self.worker.ctx.paused:
            self.worker.resume()
            self.pause_btn.setText("Durdur")
            self.overall_label.setText(self.overall_label.property("beforePause") or "Sürüyor…")
            self._log("▶ Devam ediliyor")
        else:
            self.worker.pause()
            self.pause_btn.setText("Devam et")
            self.overall_label.setProperty("beforePause", self.overall_label.text())
            self.overall_label.setText("Duraklatıldı · devam etmek için 'Devam et'e basın")
            self._log("❚❚ Duraklatıldı (indirilen kısımlar korunuyor)")

    def cancel(self) -> None:
        r = QMessageBox.question(self, "Photo AI", "Kurulum iptal edilsin mi?\n\nİndirilen kısımlar saklanır; Photo AI ya "
                                 "da Model Yöneticisi yeniden açıldığında kurulum kaldığı yerden sürer.")
        if r == QMessageBox.StandardButton.Yes:
            self.cancel_btn.setEnabled(False)
            self.worker.cancel()

    def closeEvent(self, event) -> None:
        if self.worker.isRunning():
            r = QMessageBox.question(self, "Photo AI", "Kurulum sürüyor. Kapatılsın mı?\n\nİndirilen kısımlar saklanır; "
                                     "bir sonraki açılışta kurulum kaldığı yerden sürer.")
            if r != QMessageBox.StandardButton.Yes:
                event.ignore()
                return
            self.worker.cancel()
            self.worker.wait(20000)
        event.accept()


# ====================================================================== giriş
def run_gui(argv: list[str]) -> int:
    import argparse
    p = argparse.ArgumentParser(prog="ModelManager")
    p.add_argument("--root")
    p.add_argument("--setup", action="store_true")
    p.add_argument("--components", default="")
    p.add_argument("--tab", default="overview")
    p.add_argument("--autoclose", action="store_true")
    a, _ = p.parse_known_args(argv)
    if os.name == "nt":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("SelmTalha.PhotoAI.ModelManager")
        except Exception:
            pass
    app = QApplication.instance() or QApplication(sys.argv[:1])
    app.setApplicationName(APP_NAME)
    app.setStyleSheet(T.QSS)
    layout = Layout(a.root)
    if a.setup:
        comps = [c.strip() for c in a.components.split(",") if c.strip()]
        win = SetupWindow(layout, comps, a.autoclose)
        win.show()
        app.exec()
        return 0 if win.finished_ok else 1
    pending = _pending_components(layout)
    if pending is not None:
        r = QMessageBox.question(None, "Photo AI", "Yarım kalmış bir Photo AI kurulumu var.\n\n"
                                 "Kaldığı yerden sürdürülsün mü? (Biten adımlar ve inmiş dosyalar atlanır.)")
        if r == QMessageBox.StandardButton.Yes:
            win = SetupWindow(layout, pending, False)
            win.show()
            app.exec()
            return 0 if win.finished_ok else 1
        layout.pending_setup.unlink(missing_ok=True)
    win = MainWindow(layout, a.tab)
    win.show()
    return app.exec()


def _pending_components(layout: Layout) -> list[str] | None:
    try:
        return list(json.loads(layout.pending_setup.read_text(encoding="utf-8")).get("components", []))
    except (OSError, ValueError):
        return None
