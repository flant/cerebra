"""Select checks from the complete PR diff, including deletions and renames."""
import os
import subprocess
from fnmatch import fnmatch


CI_CONTROL_FILES = {".github/workflows/ci.yml", ".github/changes.py"}


def checks(files, run_all):
    files = [path for path in files if os.path.basename(path) != "AGENTS.md"]
    run_all = run_all or any(path in CI_CONTROL_FILES for path in files)

    def touched(*patterns):
        return run_all or any(fnmatch(path, pattern) for path in files for pattern in patterns)

    return {
        "backend": touched("*.go", "go.*", "monitoring/*", "scripts/*",
                           "Dockerfile*", ".dockerignore", "internal/integration/*",
                           "tests/cluster/*", "config.example.yaml", "Makefile"),
        "notices": touched("LICENSE", "THIRD_PARTY_NOTICES", "go.*", "*.go", "scripts/notices.py",
                           "web/frontend/package*.json", "web/frontend/public/fonts/*",
                           "Makefile", "Dockerfile", ".dockerignore"),
        "ui": touched("web/frontend/*", "Dockerfile", ".dockerignore"),
        "chart": touched(".helm/*", "Makefile", "Dockerfile", ".dockerignore",
                         "tests/test_chart.py", "config.example.yaml", "internal/config/*"),
        "spec": touched("openspec/*", "tests/*.py", "*_test.go", "web/frontend/e2e/*"),
    }


if __name__ == "__main__":
    base = os.getenv("BASE_SHA")
    changed = []
    if base:
        diff = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", base, "HEAD"])
        changed = os.fsdecode(diff).split("\0")
    for job, enabled in checks(changed, run_all=not base).items():
        print(f"{job}={str(enabled).lower()}")
