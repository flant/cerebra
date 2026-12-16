"""Start the loopback-only demo with fresh credentials for each run."""

import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess

import bcrypt


def compose(*args, **kwargs):
    return subprocess.run(
        ["docker", "compose", "-f", "compose.yaml", *args],
        cwd=Path(__file__).resolve().parent, check=True, **kwargs,
    )


def search(path, body=None):
    # Run inside the demo node so OpenSearch never needs a published port.
    options = [] if body is None else ["-X", "PUT", "-H", "Content-Type: application/json", "-d", json.dumps(body)]
    result = compose("exec", "-T", "search", "curl", "-fsS", *options,
                     f"http://localhost:9200/{path}", stdout=subprocess.PIPE)
    return json.loads(result.stdout)


def seed():
    repo = "_snapshot/demo-backups"
    search(repo, {"type": "fs", "settings": {"location": "/tmp/cerebra-backups"}})
    if any(item["snapshot"] == "demo-snapshot" for item in search(f"{repo}/_all")["snapshots"]):
        return

    search("_index_template/demo-logs", {
        "index_patterns": ["demo-logs-*"],
        "template": {"settings": {"number_of_shards": 2, "number_of_replicas": 0}},
    })
    indices = ["demo-logs-2026.01.01", "demo-logs-2026.01.02", "demo-logs-2026.01.03"]
    for index in indices:
        search(f"{index}/_doc/1?refresh=true", {"service": "demo-api", "message": "Request completed"})

    # Leave the newest index uncovered so the two backup states are visible.
    result = search(f"{repo}/demo-snapshot?wait_for_completion=true", {
        "indices": ",".join(indices[:2]), "include_global_state": False,
    })
    if result["snapshot"]["state"] != "SUCCESS":
        raise SystemExit("Demo snapshot did not complete successfully.")


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--seed", action="store_true", help="Add three indices, an index template and a snapshot.")
if parser.parse_args().seed:
    compose("up", "-d", "--wait", "search")
    seed()

password = secrets.token_urlsafe(16)
account = {
    "username": "operator",
    "passwordHash": bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode(),
}
compose(
    "up", "--build", "-d", "--wait",
    env={
        **os.environ,
        "CEREBRA_AUTH_SESSION_SECRET": secrets.token_urlsafe(32),
        "CEREBRA_AUTH_BASIC_USERS": json.dumps([account]),
    },
)
print("Open http://127.0.0.1:5173 and sign in as operator")
print("Temporary password:", password)
