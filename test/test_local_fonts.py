import os
from pathlib import Path
import unittest
from unittest.mock import patch

from engine import local_fonts


class LocalFontsTest(unittest.TestCase):
    def test_exact_installed_faces_and_styles(self):
        family = (
            ("ArialMT", False, False, "arial.ttf"),
            ("ABCXYZ+Arial-BoldMT", True, False, "arialbd.ttf"),
            ("TimesNewRomanPSMT", False, False, "times.ttf"),
            ("Times New Roman Bold Italic", True, True, "timesbi.ttf"),
            ("Calibri", False, False, "calibri.ttf"),
            ("Calibri-Light", False, False, "calibril.ttf"),
            ("Segoe UI", False, False, "segoeui.ttf"),
            ("SegoeUI-BoldItalic", True, True, "segoeuiz.ttf"),
            ("Verdana", False, False, "verdana.ttf"),
            ("Verdana-Italic", False, True, "verdanai.ttf"),
        )
        for name, bold, italic, expected in family:
            with self.subTest(name=name):
                match = local_fonts.find_exact_font(name, bold, italic)
                self.assertIsNotNone(match)
                self.assertEqual(match.name.lower(), expected)

    def test_refuses_wrong_weight_or_slant(self):
        for name, bold, italic in (
            ("ArialMT", True, False), ("Arial-BoldMT", False, False),
            ("SegoeUI-Italic", False, False), ("Verdana", False, True),
        ):
            with self.subTest(name=name):
                self.assertIsNone(local_fonts.find_exact_font(name, bold, italic))

    def test_no_substitution_or_filename_lookup(self):
        # Isolate from any custom Helvetica installation on the test machine.
        fonts = Path(os.environ["SystemRoot"]) / "Fonts"
        self.addCleanup(local_fonts._font_index.cache_clear)
        local_fonts._font_index.cache_clear()
        with patch.object(local_fonts, "_installed_files", return_value=[
            Path(__file__), fonts / "arial.ttf", fonts / "times.ttf", fonts / "cour.ttf"
        ]) as scan:
            for name in (
                "", "Helvetica", "Times-Roman", "Courier", "Arial Narrow",
                "ArialMT-Regular", "ArialMT123", "arial.ttf", str(fonts / "arial.ttf"),
                "../ArialMT", r"\\server\share\arial.ttf", "ArialMT\0", "UnknownFace",
            ):
                with self.subTest(name=name):
                    self.assertIsNone(local_fonts.find_exact_font(name, False, False))
            self.assertEqual(local_fonts.find_exact_font("ArialMT", False, False), fonts / "arial.ttf")
            scan.assert_called_once()


if __name__ == "__main__":
    unittest.main()
