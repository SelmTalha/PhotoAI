"""python -m manager [--root KLASÖR] [--setup --components fooocus,default_model,standard_loras,facefusion]
python -m manager --cli setup|scan|updates [--root KLASÖR] [--components …]   (arayüzsüz, konsolda)
"""

import sys


def cli(argv: list[str]) -> int:
    import argparse
    from . import catalog as cat, components as comp, doctor
    from .jobs import Ctx
    from .paths import Layout

    p = argparse.ArgumentParser(prog="ModelManager --cli")
    p.add_argument("command", choices=["setup", "scan", "updates"])
    p.add_argument("--root")
    p.add_argument("--components", default=",".join(comp.SETUP_COMPONENTS))
    a = p.parse_args(argv)
    lay = Layout(a.root)
    lay.ensure_dirs()
    c = cat.load(lay)
    last = [0.0]

    def progress(frac: float, text: str) -> None:
        import time
        if time.monotonic() - last[0] > 5:
            last[0] = time.monotonic()
            print(f"    … {text}", flush=True)
    ctx = Ctx(progress=progress, logfile=lay.logs / "cli.log")
    if a.command == "scan":
        for i in doctor.scan(lay, c):
            print(f"{i.severity:5} {i.title} — {i.detail} [{i.fix_label}]")
        return 0
    if a.command == "updates":
        for u in comp.check_updates(lay, c):
            print(f"{u.name}: {u.current} -> {u.available} ({u.note})")
        return 0
    failed = []
    for title, fn in comp.setup_plan(lay, c, [x for x in a.components.split(",") if x]):
        try:
            fn(ctx)
        except Exception as exc:
            print(f"✗ {title}: {exc}", flush=True)
            failed.append(title)
    print("SONUÇ:", "başarılı" if not failed else "eksik: " + ", ".join(failed))
    return 1 if failed else 0


def main() -> int:
    argv = sys.argv[1:]
    if argv and argv[0] == "--cli":
        return cli(argv[1:])
    from .gui import run_gui
    return run_gui(argv)


if __name__ == "__main__":
    sys.exit(main())
