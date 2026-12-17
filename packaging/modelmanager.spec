# PyInstaller tanımı: dist\PhotoAI\ModelManager\ModelManager.exe
# packaging\build_release.py çalıştırır (ya da: python -m PyInstaller packaging/modelmanager.spec).
from pathlib import Path

ROOT = Path(SPECPATH).parent
ICON = str(ROOT / "assets" / "modelmanager.ico")

a = Analysis(
    [str(ROOT / "packaging" / "modelmanager_entry.py")],
    pathex=[str(ROOT)],
    datas=[
        (str(ROOT / "manager" / "catalog.json"), "manager"),
        (str(ROOT / "server" / "ff_prefetch.py"), "manager"),
        (ICON, "manager"),
    ],
    excludes=["tkinter", "unittest", "pydoc", "pytest", "numpy",
              "PySide6.QtWebEngineCore", "PySide6.QtWebEngineWidgets", "PySide6.QtQml", "PySide6.QtQuick",
              "PySide6.Qt3DCore", "PySide6.QtMultimedia", "PySide6.QtPdf", "PySide6.QtCharts",
              "PySide6.QtDataVisualization", "PySide6.QtNetwork", "PySide6.QtOpenGL", "PySide6.QtSql"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="ModelManager", icon=ICON, console=False,
          version=str(ROOT / "packaging" / "version_info.txt"))
COLLECT(exe, a.binaries, a.datas, name="ModelManager")
