#!/usr/bin/env python3
"""Run the compatibility matrix locally or in GitHub Actions, with disposable Docker backends."""

import argparse
import json
import subprocess
import uuid
from contextlib import ExitStack
from pathlib import Path


APP = Path(__file__).resolve().parents[1]


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def matrix():
    # Keep one version list and one launch command per product for CI and local use.
    common = ["-Ediscovery.type=single-node", "-Ecluster.name=cerebra-compatibility",
              "-Epath.repo=/tmp/cerebra-backups"]
    java = "-Xms512m -Xmx512m -XX:ActiveProcessorCount=2 -XX:-UseContainerSupport"
    # The earliest tested JDKs cannot read newer cgroup v2 layouts.
    jdk = {"JDK_JAVA_OPTIONS": "-XX:-UseContainerSupport"}
    for version in ("2.0.0", "2.16.0", "2.19.4", "3.0.0", "3.10.1"):
        env = {**jdk, "OPENSEARCH_JAVA_OPTS": java, "DISABLE_INSTALL_DEMO_CONFIG": "true",
               "DISABLE_SECURITY_PLUGIN": "true", "DISABLE_PERFORMANCE_ANALYZER_AGENT_CLI": "true"}
        yield "opensearch", version, f"opensearchproject/opensearch:{version}", env, ["opensearch", *common]
    for version in ("8.0.0", "8.19.0", "9.0.0", "9.1.0"):
        # Docker Hub never published the 9.0.0 manifest. 8.0.0 drops flags after eswrapper.
        repo = "docker.elastic.co/elasticsearch/elasticsearch" if version == "9.0.0" else "elasticsearch"
        command = ["env", "/usr/share/elasticsearch/bin/elasticsearch", *common,
                   "-Expack.security.enabled=false", "-Expack.security.autoconfiguration.enabled=false",
                   "-Expack.security.http.ssl.enabled=false", "-Eingest.geoip.downloader.enabled=false"]
        yield "elasticsearch", version, f"{repo}:{version}", {**jdk, "ES_JAVA_OPTS": java}, command


def check(product, version, image, env, command, runner):
    name = "cerebra-it-" + uuid.uuid4().hex[:12]
    memory = "rw,nodev,nosuid,uid=1000,gid=0,mode=0770"
    options = []
    for key, value in env.items():
        options.extend(["-e", f"{key}={value}"])
    with ExitStack() as cleanup:
        docker("network", "create", "--internal", name)
        cleanup.callback(docker, "network", "rm", name)
        node = docker("run", "-d", "--memory=2g", "--memory-swap=2g",
                      "--network", name, "--network-alias", "backend",
                      "--tmpfs", f"/usr/share/{product}/data:{memory},size=2g",
                      "--tmpfs", f"/tmp/cerebra-backups:{memory},size=256m",
                      *options, image, *command)
        cleanup.callback(docker, "rm", "-fv", node)
        try:
            subprocess.run(["docker", "run", "--rm", "--memory=512m", "--memory-swap=512m",
                            "--network", name,
                            "-e", "CEREBRA_TEST_URL=http://backend:9200",
                            "-e", f"CEREBRA_TEST_PRODUCT={product}",
                            "-e", f"CEREBRA_TEST_VERSION={version}", *runner], check=True)
        except subprocess.CalledProcessError:
            subprocess.run(["docker", "logs", "--tail", "30", node])
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("targets", nargs="*", help="product:version pairs, default all")
    parser.add_argument("--list", action="store_true", help="print the CI targets as JSON")
    parser.add_argument("--bin-dir", type=Path, help="reuse static check and cerebra-integration binaries")
    args = parser.parse_args()
    cases = {f"{p}:{v}": (p, v, *rest) for p, v, *rest in matrix()}
    if args.list:
        print(json.dumps(list(cases)))
        return
    unknown = set(args.targets) - cases.keys()
    if unknown:
        parser.error("choose from " + ", ".join(cases))
    if args.bin_dir is None:
        subprocess.run(["make", "integration-tools"], cwd=APP, check=True)
        args.bin_dir = APP / "out/integration"
    directory = args.bin_dir.resolve(strict=True)
    runner = ["-v", f"{directory}:/tests:ro", "-e", "CEREBRA_TEST_BINARY=/tests/cerebra-integration",
              "alpine:3.25", "/tests/check", "-test.v", "-test.timeout=6m"]
    failed = []
    for name in args.targets or cases:
        print(f"Testing {name}", flush=True)
        try:
            check(*cases[name], runner)
        except subprocess.CalledProcessError:
            failed.append(name)
    if failed:
        raise SystemExit("Failed: " + ", ".join(failed))


if __name__ == "__main__":
    main()
