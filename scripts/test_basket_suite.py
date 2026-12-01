"""Unified Python unittest/pytest bridge for the Screened Basket feature."""

import glob
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parent.parent
NODE_TEST = ROOT / "scripts" / "basket" / "test_basket.mjs"
FORBIDDEN_SITE_PATTERNS = (
    re.compile(r"trading-records", re.IGNORECASE),
    re.compile(r"index-dashboard-handoff", re.IGNORECASE),
    re.compile(r"agent\.robinhood\.com", re.IGNORECASE),
    re.compile(r"robinhood-readonly", re.IGNORECASE),
    re.compile(r'"account_id"\s*:'),
    re.compile(r'"order_id"\s*:'),
)


def run_node_slice(pattern: str) -> None:
    node_bin = shutil.which("node")
    if not node_bin:
        raise RuntimeError("Node.js binary ('node') is required to run basket tests.")
    proc = subprocess.run(
        [node_bin, "--test", f"--test-name-pattern={pattern}", str(NODE_TEST)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(
            f"Node test slice {pattern!r} failed (exit {proc.returncode}):\n"
            f"{proc.stdout}\n{proc.stderr}"
        )


def resolve_bundle_env():
    """Return (bundle_bin, env) when a working Ruby/Bundler gem set passes `bundle check`."""
    home = str(Path.home())
    candidate_dirs = [
        "/opt/homebrew/opt/ruby/bin",
        "/usr/local/opt/ruby/bin",
        *sorted(glob.glob(os.path.join(home, ".gem", "ruby", "*", "bin")), reverse=True),
        *sorted(glob.glob("/opt/homebrew/lib/ruby/gems/*/bin"), reverse=True),
        *sorted(glob.glob(os.path.join(home, ".rubies", "*", "bin")), reverse=True),
        os.path.join(home, ".rbenv", "shims"),
        os.path.join(home, ".asdf", "shims"),
        os.path.join(home, ".local", "share", "mise", "shims"),
    ]
    existing_dirs = [d for d in candidate_dirs if os.path.isdir(d)]

    env_variants = [os.environ.copy()]
    if existing_dirs:
        patched = os.environ.copy()
        patched["PATH"] = os.pathsep.join(existing_dirs + [patched.get("PATH", "")])
        env_variants.insert(0, patched)

    for env in env_variants:
        bundle_bin = shutil.which("bundle", path=env.get("PATH"))
        if not bundle_bin:
            continue
        proc = subprocess.run(
            [bundle_bin, "check"],
            cwd=str(ROOT),
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0:
            return bundle_bin, env
    return None


class BasketFeatureSuite(unittest.TestCase):
    def test_manifest_and_privacy(self):
        run_node_slice(r"^\[slice-1\]")

    def test_performance_and_contracts(self):
        run_node_slice(r"^\[slice-2\]")

    def test_ingestion_and_private_twr(self):
        run_node_slice(r"^\[slice-3\]")

    def test_dashboard_and_site(self):
        run_node_slice(r"^\[slice-4\]")

        explicit_site_dir = os.environ.get("BASKET_SITE_DIR")
        if explicit_site_dir:
            self._verify_rendered_site(Path(explicit_site_dir))
            return

        bundle_info = resolve_bundle_env()
        if bundle_info is not None:
            bundle_bin, env = bundle_info
            with tempfile.TemporaryDirectory(prefix="jlin-basket-test-") as tmp_site:
                build = subprocess.run(
                    [
                        bundle_bin,
                        "exec",
                        "jekyll",
                        "build",
                        "--source",
                        str(ROOT),
                        "--destination",
                        tmp_site,
                    ],
                    cwd=str(ROOT),
                    env=env,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(
                    build.returncode,
                    0,
                    f"Jekyll build failed:\n{build.stdout}\n{build.stderr}",
                )
                self._verify_rendered_site(Path(tmp_site))

    def _verify_rendered_site(self, site_dir: Path) -> None:
        basket_html_path = site_dir / "agentic-investing-experiment" / "index.html"
        self.assertTrue(
            basket_html_path.is_file(),
            f"Expected rendered {basket_html_path} in built site",
        )
        html = basket_html_path.read_text(encoding="utf-8")

        manifest = json.loads((ROOT / "_data" / "basket" / "basket.json").read_text(encoding="utf-8"))
        screening = json.loads((ROOT / "_data" / "basket" / "screening.json").read_text(encoding="utf-8"))

        for item in manifest["constituents"]:
            self.assertIn(f'data-symbol="{item["symbol"]}"', html)
        for ex in screening["exclusions"]:
            self.assertIn(ex["symbol"], html)
        for omitted in screening["eligible_but_omitted"]:
            self.assertIn(omitted["symbol"], html)

        self.assertIn("100.000%", html)
        self.assertIn('href="/agentic-investing-experiment/" aria-current="page">Agentic Investing Experiment</a>', html)
        self.assertLess(
            html.index('href="/cv/"'),
            html.index('href="/agentic-investing-experiment/"'),
            "Expected Agentic Investing Experiment to render after CV as the last nav tab",
        )
        self.assertRegex(html, r'id="basket-performance"[^>]*hidden')
        self.assertIn("HOLX", html)
        self.assertIn("SKYD WS", html)

        check = subprocess.run(
            [sys.executable, str(ROOT / "scripts" / "standard_site.py"), "check", "--site", str(site_dir)],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            check.returncode,
            0,
            f"standard_site.py check failed:\n{check.stdout}\n{check.stderr}",
        )

        self.assertFalse((site_dir / "screened-sp500").exists(), "screened-sp500 leaked into _site")
        self.assertFalse((site_dir / "scripts").exists(), "scripts leaked into _site")
        self.assertFalse((site_dir / ".private").exists(), ".private leaked into _site")

        for path in site_dir.rglob("*"):
            if not path.is_file() or path.suffix.lower() in {".jpg", ".png", ".pdf", ".ico", ".svg"}:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for pattern in FORBIDDEN_SITE_PATTERNS:
                self.assertIsNone(
                    pattern.search(text),
                    f"Forbidden private pattern {pattern.pattern!r} leaked into {path.relative_to(site_dir)}",
                )


if __name__ == "__main__":
    unittest.main()
