"""Koyu tema: Photo AI'ın renkleri (mor → kehribar)."""

BG = "#141419"
SURFACE = "#1b1b22"
SURFACE2 = "#22222b"
BORDER = "#2e2e3a"
TEXT = "#ececf2"
MUTED = "#9b9aad"
ACCENT = "#8b7cff"
ACCENT2 = "#ffcf6b"
OK = "#4fd18b"
WARN = "#ffb84d"
ERR = "#ff5f7a"

ICON_FONT = "Segoe Fluent Icons"
ICON_FALLBACK = "Segoe MDL2 Assets"
I_HOME, I_LIBRARY, I_IMPORT, I_SYNC, I_HEALTH = "\uE80F", "\uE8F1", "\uE8B5", "\uE895", "\uE9D9"
I_DOWNLOAD, I_FOLDER, I_DELETE, I_REFRESH = "\uE896", "\uE8B7", "\uE74D", "\uE72C"
I_OK, I_WARN, I_ERR, I_INFO, I_LOG = "\uE73E", "\uE7BA", "\uEA39", "\uE946", "\uE9F9"

QSS = f"""
* {{ font-family: 'Segoe UI Variable Text', 'Segoe UI'; font-size: 10pt; color: {TEXT}; }}
QMainWindow, QDialog, #root {{ background: {BG}; }}
QToolTip {{ background: {SURFACE2}; color: {TEXT}; border: 1px solid {BORDER}; padding: 4px 6px; }}
#sidebar {{ background: #101015; border-right: 1px solid {BORDER}; }}
#brand {{ font-size: 13pt; font-weight: 600; padding: 4px 0 0 2px; }}
#brandSub {{ color: {MUTED}; font-size: 8.5pt; }}
QPushButton#nav {{ text-align: left; padding: 9px 12px; border: none; border-radius: 8px; background: transparent;
    color: {MUTED}; font-size: 10.5pt; }}
QPushButton#nav:hover {{ background: {SURFACE}; color: {TEXT}; }}
QPushButton#nav:checked {{ background: {SURFACE2}; color: {TEXT}; border-left: 3px solid {ACCENT}; }}
QLabel#h1 {{ font-size: 17pt; font-weight: 600; }}
QLabel#h2 {{ font-size: 11.5pt; font-weight: 600; }}
QLabel#muted {{ color: {MUTED}; }}
QLabel#chip {{ border-radius: 9px; padding: 2px 9px; font-size: 8.5pt; font-weight: 600; }}
QFrame#card {{ background: {SURFACE}; border: 1px solid {BORDER}; border-radius: 12px; }}
QFrame#card:hover {{ border-color: #3b3b4b; }}
QPushButton {{ background: {SURFACE2}; border: 1px solid {BORDER}; border-radius: 8px; padding: 7px 14px; }}
QPushButton:hover {{ border-color: {ACCENT}; }}
QPushButton:pressed {{ background: #2a2a35; }}
QPushButton:disabled {{ color: #5e5d6e; border-color: #26262f; }}
QPushButton#primary {{ background: qlineargradient(x1:0,y1:0,x2:1,y2:1, stop:0 {ACCENT}, stop:1 #a88bff);
    border: none; color: white; font-weight: 600; }}
QPushButton#primary:hover {{ background: qlineargradient(x1:0,y1:0,x2:1,y2:1, stop:0 #9a8cff, stop:1 #b9a1ff); }}
QPushButton#primary:disabled {{ background: #3a3650; color: #8f8aa8; }}
QPushButton#danger {{ color: {ERR}; }}
QPushButton#link {{ background: transparent; border: none; color: {ACCENT}; padding: 2px 4px; }}
QPushButton#link:hover {{ text-decoration: underline; }}
QProgressBar {{ background: {SURFACE2}; border: none; border-radius: 4px; height: 8px; text-align: center; color: transparent; }}
QProgressBar::chunk {{ border-radius: 4px; background: qlineargradient(x1:0,y1:0,x2:1,y2:0, stop:0 {ACCENT}, stop:1 {ACCENT2}); }}
QPlainTextEdit#log {{ background: #0e0e12; border: 1px solid {BORDER}; border-radius: 8px;
    font-family: 'Cascadia Mono', Consolas; font-size: 8.8pt; color: #c9c8d6; padding: 6px; }}
QScrollArea {{ border: none; background: transparent; }}
QScrollArea > QWidget > QWidget {{ background: transparent; }}
QScrollBar:vertical {{ background: transparent; width: 10px; margin: 2px; }}
QScrollBar::handle:vertical {{ background: #34343f; border-radius: 4px; min-height: 30px; }}
QScrollBar::handle:vertical:hover {{ background: #45455a; }}
QScrollBar::add-line, QScrollBar::sub-line {{ height: 0; }}
QScrollBar:horizontal {{ height: 0; }}
QTableWidget {{ background: {SURFACE}; border: 1px solid {BORDER}; border-radius: 10px; gridline-color: transparent;
    selection-background-color: #2c2840; alternate-background-color: #1e1e26; }}
QHeaderView::section {{ background: {SURFACE}; color: {MUTED}; border: none; border-bottom: 1px solid {BORDER};
    padding: 6px 8px; font-weight: 600; }}
QTableWidget::item {{ padding: 4px 6px; }}
QComboBox {{ background: {SURFACE2}; border: 1px solid {BORDER}; border-radius: 6px; padding: 4px 8px; }}
QComboBox QAbstractItemView {{ background: {SURFACE2}; border: 1px solid {BORDER}; selection-background-color: #33305a; }}
QCheckBox::indicator {{ width: 16px; height: 16px; border-radius: 4px; border: 1px solid #4a4a5c; background: {SURFACE2}; }}
QCheckBox::indicator:checked {{ background: {ACCENT}; border-color: {ACCENT}; }}
QRadioButton::indicator {{ width: 14px; height: 14px; border-radius: 7px; border: 1px solid #4a4a5c; background: {SURFACE2}; }}
QRadioButton::indicator:checked {{ background: {ACCENT}; border-color: {ACCENT}; }}
#dropzone {{ border: 2px dashed #3d3a5c; border-radius: 14px; background: #17161f; }}
#dropzone[hover="true"] {{ border-color: {ACCENT}; background: #1d1a2c; }}
#statusbar {{ background: #101015; border-top: 1px solid {BORDER}; }}
"""
