"""Catch missing verification notes and stale test references in active OpenSpec specs."""

import re
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class SpecificationTests(unittest.TestCase):
    def test_verification_references(self):
        names = set()
        for path in ROOT.rglob("*_test.go"):
            names.update(re.findall(r"^func (Test\w+)\(", path.read_text(), re.MULTILINE))
        browser = {p.name for p in (ROOT / "web/frontend/e2e").rglob("*.spec.ts")}
        chart = set(re.findall(r"def (test_\w+)\(", (ROOT / "tests/test_chart.py").read_text()))
        specs = sorted((ROOT / "openspec/specs").glob("*/spec.md"))
        self.assertTrue(specs)
        for path in specs:
            requirements = path.read_text().split("### Requirement: ")[1:]
            self.assertTrue(requirements, path)
            for requirement in requirements:
                with self.subTest(spec=path.parent.name, requirement=requirement.splitlines()[0]):
                    intro, separator, _ = requirement.partition("#### Scenario:")
                    self.assertTrue(separator, "missing scenario")
                    self.assertEqual(requirement.count("Verification:"), 1)
                    self.assertLessEqual(len(intro.partition("\n")[2].strip()), 500)
                    check = intro.partition("Verification:")[2].strip()
                    self.assertRegex(check, r"`[^`\n]+`", "name the check before the first scenario")
                    for test in re.findall(r"`(Test\w+)", check):
                        self.assertIn(test, names, f"unknown Go test {test}")
                    for file in re.findall(r"([\w-]+\.spec\.ts)", check):
                        self.assertIn(file, browser, f"unknown Playwright file {file}")
                    for test in re.findall(r"`(test_\w+)`", check):
                        self.assertIn(test, chart, f"unknown Helm check {test}")


if __name__ == "__main__":
    unittest.main()
