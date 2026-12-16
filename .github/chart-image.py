"""Resolve the default chart image and validate both release versions."""
import re
import sys
from pathlib import Path

import yaml


chart = yaml.safe_load(Path(".helm/Chart.yaml").read_text())
if sys.argv[1] != chart["version"]:
    sys.exit("chart tag must match .helm/Chart.yaml version")

image = yaml.safe_load(Path(".helm/values.yaml").read_text())["image"]
if image["tag"]:
    sys.exit("leave image.tag empty in the published chart to use appVersion")
version = chart["appVersion"]
if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version):
    sys.exit("appVersion must match a stable application release")
print(f"CHART_IMAGE={image['repository']}:{version}")
