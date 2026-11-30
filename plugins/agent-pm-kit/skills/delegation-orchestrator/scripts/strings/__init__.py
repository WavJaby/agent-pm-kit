"""quota_report page strings per language: one module per language, each defining LANG (the page's html lang) and T (same keys and str.format fields in every module)."""
import importlib

LANGS = ("en", "zh_hant")  # shipped modules; tests/test_parity.py checks their keys and fields equal


def module_name(code):
    """BCP-47 code -> module name: zh* -> zh_hant (the only Chinese table, Traditional); anything else, empty included -> en."""
    return "zh_hant" if (code or "").strip().lower().startswith("zh") else "en"


def load(code):
    return importlib.import_module(f"{__name__}.{module_name(code)}")
