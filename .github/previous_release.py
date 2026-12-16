"""Find a published baseline in the tagged commit's history."""
import json
import re
import subprocess
import sys


STABLE = re.compile(r"(chart-v|v)(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")


def version(match):
    return tuple(map(int, match.groups()[1:]))


def previous_tag(tag, releases, reachable):
    current = STABLE.fullmatch(tag)
    if not current:
        raise ValueError(f"Invalid release tag: {tag}")

    candidates = {}
    for release in releases:
        name = release["tag_name"]
        if release["draft"] or release["prerelease"] or not release["published_at"]:
            continue
        match = STABLE.fullmatch(name)
        if match and match[1] == current[1] and name in reachable and version(match) < version(current):
            candidates[version(match)] = name
    return candidates[max(candidates)] if candidates else ""


def main(tag):
    pages = json.loads(subprocess.check_output([
        "gh", "api", "--paginate", "--slurp", "repos/{owner}/{repo}/releases?per_page=100",
    ]))
    releases = (release for page in pages for release in page)
    tags = subprocess.check_output(["git", "tag", "--merged", "HEAD"], text=True)
    previous = previous_tag(tag, releases, set(tags.splitlines()))
    print(f"PREVIOUS_TAG={previous}")


if __name__ == "__main__":
    main(sys.argv[1])
