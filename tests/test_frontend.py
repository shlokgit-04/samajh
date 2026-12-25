"""Run the browser-script regression suite with Node's built-in test runner."""
import re
import shutil
import subprocess
from html.parser import HTMLParser
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

VOID_ELEMENTS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
}


class _DocumentOutline(HTMLParser):
    def __init__(self):
        super().__init__()
        self.stack = []
        self.elements = {}
        self.primary_order = []

    def _record(self, tag, attrs):
        attrs = dict(attrs)
        ancestors = [a.get("id") for _, a in self.stack if a.get("id")]
        ancestor_tags = [t for t, _ in self.stack]
        if "id" in attrs:
            assert attrs["id"] not in self.elements, f"Duplicate ID: {attrs['id']}"
            self.elements[attrs["id"]] = (tag, attrs, ancestors, ancestor_tags)
        if attrs.get("data-primary"):
            self.primary_order.append(attrs["data-primary"])

    def handle_starttag(self, tag, attrs):
        self._record(tag, attrs)
        if tag not in VOID_ELEMENTS:
            self.stack.append((tag, dict(attrs)))

    def handle_startendtag(self, tag, attrs):
        self._record(tag, attrs)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                return


def test_five_destinations_are_separate_panels():
    html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
    outline = _DocumentOutline()
    outline.feed(html)

    assert outline.primary_order == ["home", "explore", "sarthi", "docs", "profile"]
    assert "id=\"tabs\"" not in html
    sarthi_nav = re.search(
        r'<a[^>]*data-primary="sarthi".*?</a>', html, re.DOTALL
    )
    assert sarthi_nav and "M21 15" in sarthi_nav.group(0)
    assert re.search(r'id="sarthi-workspace".*?<img src="/sarthi-logo.svg"', html, re.DOTALL)

    pages = {
        attrs["data-page"]: page_id
        for page_id, (_, attrs, _, _) in outline.elements.items()
        if "data-page" in attrs
    }
    assert pages == {
        "home": "home", "explore": "panel-explore", "docs": "panel-work",
        "sarthi": "sarthi-page", "profile": "panel-profile",
    }
    for name, page_id in pages.items():
        _, attrs, ancestors, _ = outline.elements[page_id]
        assert ancestors == ["app-shell"]
        assert ("hidden" in attrs) == (name != "home")
        assert ("inert" in attrs) == (name != "home")
    for tab in ("dash", "doc", "forms", "track", "foryou", "autofill", "centres"):
        assert outline.elements[f"panel-{tab}"][2] == ["app-shell", "sarthi-page"]

    independent = ("panel-dash", "panel-explore", "panel-work", "panel-profile")
    for panel_id in independent:
        assert panel_id in outline.elements
        _, attrs, ancestors, ancestor_tags = outline.elements[panel_id]
        assert "hidden" in attrs
        assert "app-shell" in ancestors
        assert "main" in ancestor_tags
        for other in independent:
            if other != panel_id:
                assert other not in ancestors

    assert "panel-dash" in outline.elements["sarthi-workspace"][2]
    assert "panel-work" in outline.elements["work-view"][2]
    assert "panel-profile" in outline.elements["profile-title"][2]
    assert "profile-export" in outline.elements
    assert "profile-delete" in outline.elements


def test_frontend_js_regressions():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is not available to run frontend script tests")
    result = subprocess.run(
        [node, "--test", str(ROOT / "tests" / "frontend.test.mjs")],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + "\n" + result.stderr


def test_sarthi_agent_frontend():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is not available to run SARTHI agent tests")
    result = subprocess.run(
        [node, "--test", str(ROOT / "tests" / "sarthi.test.mjs")],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + "\n" + result.stderr


def test_translation_coverage():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is not available to run translation tests")
    result = subprocess.run(
        [node, "--test", str(ROOT / "tests" / "i18n.test.mjs")],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + "\n" + result.stderr
