import importlib.util
from pathlib import Path
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("audit_appimage", ROOT / "scripts/linux/audit-appimage.py")
audit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(audit)


class AppImageIcons(unittest.TestCase):
    def test_exact_brand_assets_and_appdir_containment(self):
        with tempfile.TemporaryDirectory() as work:
            appdir = Path(work) / "AppDir"
            files = {}
            for size in (32, 64, 128, 256, 512):
                dimension = f"{size}x{size}"
                target = appdir / "usr/share/icons/hicolor" / dimension / "apps/chatplus-desktop.png"
                target.parent.mkdir(parents=True)
                source = ROOT / "src-tauri/icons" / ("icon.png" if size == 512 else f"{dimension}.png")
                target.write_bytes(source.read_bytes())
                files[size] = target
            (appdir / "chatplus-desktop.png").symlink_to(files[64].relative_to(appdir))
            root_icon = appdir / ".DirIcon"
            for size in (64, 512):
                root_icon.symlink_to(files[size].relative_to(appdir))
                audit.check_brand_icons(appdir, "chatplus-desktop")
                root_icon.unlink()

            escape = Path(work) / "outside.png"
            escape.write_bytes(files[64].read_bytes())
            root_icon.symlink_to(escape)
            with self.assertRaisesRegex(SystemExit, "inside AppDir"):
                audit.check_brand_icons(appdir, "chatplus-desktop")
            root_icon.unlink()
            root_icon.write_bytes(b"unapproved")
            with self.assertRaisesRegex(SystemExit, "AppDir icon differs"):
                audit.check_brand_icons(appdir, "chatplus-desktop")
            root_icon.unlink()
            root_icon.symlink_to(files[64].relative_to(appdir))
            files[128].write_bytes(files[64].read_bytes())
            with self.assertRaisesRegex(SystemExit, "128x128 desktop icon differs"):
                audit.check_brand_icons(appdir, "chatplus-desktop")


if __name__ == "__main__":
    unittest.main()
