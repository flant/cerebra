"""Classify PR metadata without checking out or executing the proposed changes."""
import json
import subprocess
import sys
from urllib.parse import quote


APP = "scope:app-only"
CHART = "scope:chart-only"
BOTH = "scope:both"

CHART_FILES = {
    "tests/test_chart.py", "docs/examples/helm-values.yaml",
    ".github/chart-image.py", ".github/release-chart.yml",
}
APP_FILES = {"Dockerfile", "THIRD_PARTY_NOTICES", "go.mod", "go.sum", "config.example.yaml", ".github/release.yml"}
SHARED_DOCS = {"docs/deployment.md", "docs/development.md"}
APP_DIRS = ("cmd/", "internal/", "web/", "monitoring/", "scripts/", "tests/cluster/")


def is_application(path):
    if path.startswith("docs/"):
        return path not in SHARED_DOCS and path not in CHART_FILES
    return path.startswith(APP_DIRS) or path in APP_FILES


def scope(files):
    paths = {item[key] for item in files for key in ("filename", "previous_filename") if key in item}
    chart = any(path.startswith(".helm/") or path in CHART_FILES for path in paths)
    app = any(is_application(path) for path in paths)
    # Shared files such as the deployment guide often accompany a single component.
    if app == chart:
        return BOTH
    return APP if app else CHART


def api(*args):
    return subprocess.check_output(["gh", "api", *args])


def label(number):
    repo = "repos/{owner}/{repo}"
    pull = f"{repo}/pulls/{number}"
    pr = json.loads(api(pull))
    pages = json.loads(api("--paginate", "--slurp", f"{pull}/files?per_page=100"))
    files = [item for page in pages for item in page]
    if len(files) != pr["changed_files"]:
        sys.exit("Incomplete PR file list. Check the scope label manually before merging.")

    wanted = scope(files)
    current = {item["name"] for item in pr["labels"]}
    labels = f"{repo}/issues/{number}/labels"
    if wanted not in current:
        api("--method", "POST", labels, "-f", f"labels[]={wanted}")
    for stale in (current & {APP, CHART, BOTH}) - {wanted}:
        api("--method", "DELETE", f"{labels}/{quote(stale)}")


if __name__ == "__main__":
    label(int(sys.argv[1]))
