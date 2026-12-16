"""Find the published baseline and latest-version flags for a release tag."""
import json
import re
import subprocess
import sys


STABLE = re.compile(r"(chart-v|v)(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")


def version(match):
    return tuple(map(int, match.groups()[1:]))


def published_family_versions(tag, releases):
    current = STABLE.fullmatch(tag)
    if not current:
        raise ValueError(f"Invalid release tag: {tag}")

    versions = []
    for release in releases:
        name = release["tag_name"]
        if release["draft"] or release["prerelease"] or not release["published_at"]:
            continue
        match = STABLE.fullmatch(name)
        if match and match[1] == current[1]:
            versions.append((version(match), name))
    return version(current), versions


def previous_tag(tag, releases, reachable):
    current_version, versions = published_family_versions(tag, releases)
    candidates = {
        ver: name for ver, name in versions
        if name in reachable and ver < current_version
    }
    return candidates[max(candidates)] if candidates else ""


def release_flags(tag, releases):
    current_version, versions = published_family_versions(tag, releases)
    is_latest = all(ver <= current_version for ver, _ in versions)
    is_latest_minor = all(
        ver <= current_version for ver, _ in versions
        if ver[:2] == current_version[:2]
    )
    return is_latest, is_latest_minor


def main(tag):
    pages = json.loads(subprocess.check_output([
        "gh", "api", "--paginate", "--slurp", "repos/{owner}/{repo}/releases?per_page=100",
    ]))
    releases = [release for page in pages for release in page]
    tags = subprocess.check_output(["git", "tag", "--merged", "HEAD"], text=True)
    previous = previous_tag(tag, releases, set(tags.splitlines()))
    is_latest, is_latest_minor = release_flags(tag, releases)
    print(f"PREVIOUS_TAG={previous}")
    print(f"IS_LATEST={'true' if is_latest else 'false'}")
    print(f"IS_LATEST_MINOR={'true' if is_latest_minor else 'false'}")


if __name__ == "__main__":
    main(sys.argv[1])
