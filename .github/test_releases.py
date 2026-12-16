"""Offline checks for GitHub release metadata and PR scope labels."""
import json
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import changes
import previous_release
import release_scope as labels


def published(tag, **overrides):
    return {"tag_name": tag, "draft": False, "prerelease": False,
            "published_at": "2026-01-01T00:00:00Z", **overrides}


class ReleaseHistory(unittest.TestCase):
    def test_interleaved_releases(self):
        history = []
        for tag, expected in [
            ("v0.1.0", ""),
            ("chart-v0.1.0", ""),
            ("chart-v0.1.1", "chart-v0.1.0"),
            ("v0.1.9", "v0.1.0"),
            ("v0.1.10", "v0.1.9"),
            ("chart-v0.2.0", "chart-v0.1.1"),
            ("v0.2.0", "v0.1.10"),
        ]:
            with self.subTest(tag=tag):
                releases = [published(name) for name in history]
                self.assertEqual(previous_release.previous_tag(tag, releases, set(history)), expected)
                history.append(tag)

    def test_published_reachable_stable_versions_only(self):
        releases = [
            published("v1.10.0"), published("v1.9.9"), published("v1.11.0", draft=True),
            published("v1.12.0", prerelease=True), published("v1.13.0", published_at=None),
            published("v1.14.0"), published("v1.15.0-rc.1"), published("v1.016.0"),
            published("v1.20.0"), published("v2.0.0"), published("chart-v1.19.0"),
        ]
        tags = {r["tag_name"] for r in releases} | {"v1.18.0"}
        tags.remove("v1.14.0")
        self.assertEqual(previous_release.previous_tag("v1.20.0", releases, tags), "v1.10.0")
        self.assertEqual(previous_release.previous_tag("v1.20.0", releases, set()), "")

    def test_release_flags_for_latest_and_backports(self):
        self.assertEqual(previous_release.release_flags("v0.1.0", []), (True, True))
        releases = [
            published("v0.1.0"), published("v0.2.0"),
            published("v0.3.0", draft=True), published("v0.4.0", prerelease=True),
            published("chart-v9.9.9"),
        ]
        self.assertEqual(previous_release.release_flags("v0.2.1", releases), (True, True))
        self.assertEqual(previous_release.release_flags("v0.1.1", releases), (False, True))
        self.assertEqual(previous_release.release_flags("v0.1.0", releases + [published("v0.1.2")]), (False, False))

    @patch("previous_release.subprocess.check_output")
    def test_previous_release_on_another_page(self, command):
        command.side_effect = [json.dumps([[published("v2.0.0")], [published("chart-v1.0.0")]]),
                               "chart-v1.0.0\nv2.0.0\n"]
        with redirect_stdout(StringIO()) as output:
            previous_release.main("chart-v1.0.1")
        self.assertEqual(output.getvalue(), "PREVIOUS_TAG=chart-v1.0.0\nIS_LATEST=true\nIS_LATEST_MINOR=true\n")
        self.assertIn("--paginate", command.call_args_list[0].args[0])


class ReleaseScope(unittest.TestCase):
    def test_paths(self):
        for paths, expected in [
            (["internal/authn/login.go", "docs/deployment.md"], labels.APP),
            (["docs/console.md"], labels.APP),
            (["web/frontend/package.json"], labels.APP),
            (["THIRD_PARTY_NOTICES"], labels.APP),
            ([".helm/Chart.yaml", "README.md"], labels.CHART),
            (["tests/test_chart.py", "docs/examples/helm-values.yaml"], labels.CHART),
            ([".helm/values.yaml", "cmd/cerebra/main.go"], labels.BOTH),
            ([".helm/values.yaml", "Dockerfile"], labels.BOTH),
            (["Makefile"], labels.BOTH),
        ]:
            with self.subTest(paths=paths):
                self.assertEqual(labels.scope([{"filename": path} for path in paths]), expected)
        rename = {"filename": ".helm/new", "previous_filename": "internal/old"}
        self.assertEqual(labels.scope([rename]), labels.BOTH)

    @patch("release_scope.api")
    def test_only_scope_changes_after_a_push(self, api):
        api.side_effect = [
            json.dumps({"changed_files": 2, "labels": [{"name": labels.CHART}, {"name": "bug"}]}),
            json.dumps([[{"filename": ".helm/values.yaml"}], [{"filename": "web/$(exit 1)"}]]),
            "", "",
        ]
        labels.label(42)
        self.assertIn("--paginate", api.call_args_list[1].args)
        self.assertEqual(api.call_args_list[2].args[-1], "labels[]=scope:both")
        self.assertTrue(api.call_args_list[3].args[-1].endswith("/labels/scope%3Achart-only"))
        self.assertEqual(api.call_count, 4)

    @patch("release_scope.api")
    def test_truncated_diff_does_not_change_labels(self, api):
        api.side_effect = ['{"changed_files": 3001}', '[[{"filename": "web/a"}]]']
        with self.assertRaises(SystemExit):
            labels.label(42)
        self.assertEqual(api.call_count, 2)

    def test_configs_differ_only_in_the_excluded_scope(self):
        root = Path(__file__).parent
        app = (root / "release.yml").read_text()
        chart = (root / "release-chart.yml").read_text()
        self.assertIn(labels.CHART, app)
        self.assertEqual(chart, app.replace(labels.CHART, labels.APP))
        self.assertNotIn(labels.BOTH, app)
        self.assertNotIn("categories:", app)


class ChangeSelection(unittest.TestCase):
    def test_non_ci_github_files_do_not_trigger_full_suite(self):
        for path in [
            ".github/dependabot.yml",
            ".github/ISSUE_TEMPLATE/bug_report.yml",
            ".github/PULL_REQUEST_TEMPLATE.md",
            ".github/workflows/release.yml",
            "README.md",
        ]:
            with self.subTest(path=path):
                self.assertEqual(changes.checks([path], run_all=False), {
                    "backend": False, "notices": False, "ui": False, "chart": False, "spec": False,
                })

    def test_ci_control_files_and_run_all_enable_every_suite(self):
        all_on = {"backend": True, "notices": True, "ui": True, "chart": True, "spec": True}
        self.assertEqual(changes.checks([], run_all=True), all_on)
        for path in [".github/workflows/ci.yml", ".github/changes.py"]:
            with self.subTest(path=path):
                self.assertEqual(changes.checks([path], run_all=False), all_on)

    def test_targeted_suites(self):
        self.assertEqual(changes.checks(["cmd/cerebra/main.go"], run_all=False), {
            "backend": True, "notices": True, "ui": False, "chart": False, "spec": False,
        })
        self.assertEqual(changes.checks([".helm/Chart.yaml"], run_all=False), {
            "backend": False, "notices": False, "ui": False, "chart": True, "spec": False,
        })


if __name__ == "__main__":
    unittest.main()
