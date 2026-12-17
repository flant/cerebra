"""Render only synthetic values. No kubeconfig or production secrets required."""

import json
import subprocess
import unittest
from pathlib import Path

import yaml


CHART = Path(__file__).resolve().parents[1] / ".helm"


def template(values):
    return subprocess.run(
        ["helm", "template", "cerebra", str(CHART), "--namespace", "ci",
         "-f", "-"],
        input=yaml.safe_dump(values), text=True, capture_output=True,
    )


def render(**values):
    result = template(values)
    if result.returncode:
        raise AssertionError(result.stderr)
    resources = {}
    for item in yaml.safe_load_all(result.stdout):
        if item:
            kind = item["kind"]
            if kind in resources:
                raise AssertionError(f"unexpected second {kind}")
            resources[kind] = item
    return resources


def config(resources):
    return yaml.safe_load(resources["ConfigMap"]["data"]["config.yaml"])


def pod(resources):
    return resources["Deployment"]["spec"]["template"]["spec"]


class ChartTests(unittest.TestCase):
    def test_pod(self):
        default = render()
        spec = default["Deployment"]["spec"]
        self.assertEqual(spec["revisionHistoryLimit"], 3)
        self.assertEqual(spec["replicas"], 1)
        spec["replicas"] = 2
        self.assertEqual(render(replicaCount=2), default)
        workload = pod(default)
        self.assertFalse(workload["automountServiceAccountToken"])
        self.assertEqual(workload["securityContext"], {
            "runAsNonRoot": True, "runAsUser": 65532, "runAsGroup": 65532,
            "seccompProfile": {"type": "RuntimeDefault"},
        })
        container, = workload["containers"]
        self.assertEqual(container["securityContext"], {
            "allowPrivilegeEscalation": False, "readOnlyRootFilesystem": True,
            "capabilities": {"drop": ["ALL"]},
        })
        self.assertNotIn("priorityClassName", workload)
        self.assertNotIn("VerticalPodAutoscaler", default)
        self.assertEqual(container["resources"]["requests"], {"cpu": "20m", "memory": "128Mi"})
        self.assertEqual(container["resources"]["limits"], {"memory": "256Mi"})
        scheduling = dict(nodeSelector={"pool": "test"}, tolerations=[{"operator": "Exists"}],
                          imagePullSecrets=[{"name": "pull"}], priorityClassName="high",
                          affinity={"nodeAffinity": {"preferredDuringSchedulingIgnoredDuringExecution": []}})
        custom = pod(render(**scheduling))
        for key, value in scheduling.items():
            self.assertEqual(custom[key], value)

    def test_vpa(self):
        for policy, expected in [({}, "Off"), ({"updateMode": "Initial"}, "Initial")]:
            with self.subTest(policy=policy):
                resources = render(vpa={"enabled": True, "updatePolicy": policy})
                vpa = resources["VerticalPodAutoscaler"]["spec"]
                self.assertEqual(vpa["targetRef"]["name"], resources["Deployment"]["metadata"]["name"])
                self.assertEqual(vpa["updatePolicy"], {"updateMode": expected})

    def test_image(self):
        version = yaml.safe_load((CHART / "Chart.yaml").read_text())["appVersion"]
        default = pod(render())
        self.assertNotIn("imagePullSecrets", default)
        self.assertEqual(default["containers"][0]["image"], f"ghcr.io/flant/cerebra:{version}")
        for image, expected in [
            ({"repository": "mirror.test:5000/app"}, f"mirror.test:5000/app:{version}"),
            ({"tag": "custom"}, "ghcr.io/flant/cerebra:custom"),
            ({"repository": "mirror.test/app", "tag": "1.2.3"}, "mirror.test/app:1.2.3"),
        ]:
            with self.subTest(image=image):
                self.assertEqual(pod(render(image=image))["containers"][0]["image"], expected)

    def test_ports_and_discovery(self):
        for enabled, monitor, port in [(True, False, 8081), (True, True, 8787), (False, True, 8081)]:
            with self.subTest(enabled=enabled, monitor=monitor):
                values = {} if not monitor else {
                    "healthPort": port,
                    "metrics": {"enabled": enabled, "podMonitor": {"enabled": monitor, "labels": {"release": "ops"}}},
                }
                r = render(**values)
                cfg = config(r)
                self.assertIs(cfg["metrics"]["enabled"], enabled)
                self.assertEqual(cfg["healthPort"], port)
                service = r["Service"]["spec"]
                self.assertEqual(service["type"], "ClusterIP")
                self.assertEqual(service["ports"], [{"name": "http", "port": 5173, "targetPort": "http"}])
                self.assertEqual(service.get("sessionAffinity", "None"), "None")
                container, = pod(r)["containers"]
                self.assertEqual({p["name"]: p["containerPort"] for p in container["ports"]},
                                 {"http": 5173, "health": port})
                for probe, interval in [("readinessProbe", 5), ("livenessProbe", 20)]:
                    self.assertEqual(container[probe]["httpGet"], {"path": "/healthz", "port": "health"})
                    self.assertEqual(container[probe]["periodSeconds"], interval)
                self.assertEqual(container["livenessProbe"]["failureThreshold"], 3)
                self.assertEqual("PodMonitor" in r, enabled and monitor)
                if enabled and monitor:
                    pm = r["PodMonitor"]
                    self.assertEqual(pm["metadata"]["labels"]["release"], "ops")
                    self.assertEqual(pm["spec"]["podMetricsEndpoints"], [{"path": "/metrics", "port": "health"}])
                    self.assertEqual(pm["spec"]["selector"]["matchLabels"], service["selector"])
                    self.assertLessEqual(service["selector"].items(),
                                         r["Deployment"]["spec"]["template"]["metadata"]["labels"].items())

    def test_ingress(self):
        self.assertNotIn("Ingress", render())
        host = "ui.example.test"
        plain = render(ingress={"host": host})
        self.assertNotIn("Certificate", plain)
        self.assertNotIn("ingressClassName", plain["Ingress"]["spec"])
        r = render(ingress=dict(host=host, className="controller", clusterIssuer="test-ca"))
        ingress = r["Ingress"]["spec"]
        self.assertNotIn("annotations", r["Ingress"]["metadata"])
        custom_ingress = render(ingress=dict(host=host, annotations={"nginx.ingress.kubernetes.io/proxy-body-size": "10m", "custom/a": "b"}))
        self.assertEqual(
            custom_ingress["Ingress"]["metadata"]["annotations"],
            {"nginx.ingress.kubernetes.io/proxy-body-size": "10m", "custom/a": "b"},
        )
        self.assertEqual(ingress["ingressClassName"], "controller")
        self.assertEqual(ingress["tls"], [{"hosts": [host], "secretName": "cerebra-tls"}])
        rule, = ingress["rules"]
        self.assertEqual(rule["host"], host)
        route, = rule["http"]["paths"]
        self.assertEqual((route["path"], route["pathType"]), ("/", "Prefix"))
        self.assertEqual(route["backend"]["service"], {"name": "cerebra", "port": {"name": "http"}})
        cert = r["Certificate"]["spec"]
        self.assertNotIn("annotations", r["Certificate"]["metadata"])
        self.assertEqual(cert["dnsNames"], [host])
        self.assertEqual(cert["secretName"], "cerebra-tls")
        self.assertEqual(cert["issuerRef"], {"name": "test-ca", "kind": "ClusterIssuer"})

    def test_config_and_secret(self):
        hosts = [dict(name="first", url="https://first.example.test"),
                 dict(name="second", url="https://second.example.test", responseLimits={"shardsMiB": 22})]
        basic = [{"username": "demo", "passwordHash": "fixture-hash"}]
        r = render(hosts=hosts, auth=dict(session={"secret": "fixture-signing"}, basicUsers=basic,
                   hostCredentials={"second": {"username": "fixture-account", "password": "fixture-pass"}}))
        cfg = config(r)
        self.assertNotIn("fixture-", str(cfg))
        self.assertEqual(config(render())["snapshotCache"]["restoreProgressLimit"], 32)
        self.assertEqual(config(render(snapshotCache={"restoreProgressLimit": 64}))["snapshotCache"]["restoreProgressLimit"], 64)
        self.assertEqual(cfg["hosts"][1]["responseLimits"], {"shardsMiB": 22})
        secret = r["Secret"]["stringData"]
        self.assertEqual(json.loads(secret.pop("CEREBRA_AUTH_BASIC_USERS")), basic)
        self.assertEqual(secret, {"CEREBRA_AUTH_SESSION_SECRET": "fixture-signing",
                                  "CEREBRA_HOST_1_AUTH_USER": "fixture-account",
                                  "CEREBRA_HOST_1_AUTH_PASS": "fixture-pass"})
        container, = pod(r)["containers"]
        self.assertEqual(container["envFrom"], [{"secretRef": {"name": "cerebra"}}])
        self.assertIn({"name": "config", "mountPath": "/etc/cerebra", "readOnly": True}, container["volumeMounts"])
        self.assertIn({"name": "config", "configMap": {"name": "cerebra"}}, pod(r)["volumes"])

    def test_oidc(self):
        hosts = [dict(name=name, url=f"https://{name}.example.test", roleMapping={"dexGroups": roles})
                 for name, roles in [("one", {"ops": "admin"}), ("two", {"read": "viewer", "ops": "viewer"})]]
        auth = {name: {"issuer": f"https://{name}.example.test", "clientId": name, "clientSecret": f"fixture-{name}"}
                for name in ("dex", "keycloak", "gitlab")}
        r = render(hosts=hosts, auth=auth, ingress={"host": "ui.example.test"})
        cfg = config(r)["auth"]
        self.assertNotIn("fixture-", str(cfg))
        managed = r["DexClient"]["spec"]
        self.assertEqual(managed["allowedGroups"], ["ops", "read"])
        self.assertEqual(managed["redirectURIs"], ["https://ui.example.test/auth/callback"])
        self.assertEqual(cfg["dex"]["redirectUrl"], managed["redirectURIs"][0])
        env = {e["name"]: e for e in pod(r)["containers"][0]["env"]}
        self.assertEqual(env["CEREBRA_AUTH_DEX_CLIENT_ID"]["value"], "dex-client-dex-cerebra:ci")
        self.assertEqual(env["CEREBRA_AUTH_DEX_CLIENT_SECRET"]["valueFrom"]["secretKeyRef"],
                         {"name": "dex-client-dex-cerebra", "key": "clientSecret"})
        secret = r["Secret"]["stringData"]
        self.assertNotIn("CEREBRA_AUTH_DEX_CLIENT_SECRET", secret)
        for name in ("keycloak", "gitlab"):
            self.assertEqual(cfg[name]["redirectUrl"], f"https://ui.example.test/auth/{name}/callback")
            self.assertEqual(secret[f"CEREBRA_AUTH_{name.upper()}_CLIENT_SECRET"], f"fixture-{name}")
            self.assertEqual(secret[f"CEREBRA_AUTH_{name.upper()}_CLIENT_ID"], name)
        auth["dex"]["deployDexClient"] = False
        external = render(auth=auth, ingress={"host": "ui.example.test"})
        self.assertNotIn("DexClient", external)
        self.assertEqual(external["Secret"]["stringData"]["CEREBRA_AUTH_DEX_CLIENT_SECRET"], "fixture-dex")
        with_extras = render(
            hosts=hosts, ingress={"host": "ui.example.test"},
            auth={
                "dex": {"issuer": "https://dex.example.test", "scopes": ["openid", "groups"], "discoveryHost": "dex:5556"},
                "customRoles": {"ops": ["cluster:read", "index:template:read"]},
            },
        )
        extra_auth = config(with_extras)["auth"]
        self.assertEqual(extra_auth["dex"]["scopes"], ["openid", "groups"])
        self.assertEqual(extra_auth["dex"]["discoveryHost"], "dex:5556")
        self.assertEqual(extra_auth["customRoles"], {"ops": ["cluster:read", "index:template:read"]})

    def test_rollout_checksums(self):
        def checksums(**overrides):
            return render(**overrides)["Deployment"]["spec"]["template"]["metadata"]["annotations"]
        default = checksums()
        for change, expected in [({"thresholds": {"heapWarnPercent": 71}}, "checksum/config"),
                                 ({"metrics": {"enabled": False}}, "checksum/config"),
                                 ({"auth": {"session": {"secret": "fixture-new"}}}, "checksum/secret")]:
            new = checksums(**change)
            self.assertEqual({k for k in default if new[k] != default[k]}, {expected})

    def test_ca(self):
        mount = {"name": "ca", "mountPath": "/etc/ca", "readOnly": True}
        volume = {"name": "ca", "secret": {"secretName": "existing-ca"}}
        r = render(hosts=[dict(name="one", url="https://one.example.test", caCertFile="/etc/ca/root.pem")],
                   extraVolumes=[volume], extraVolumeMounts=[mount])
        host, = config(r)["hosts"]
        self.assertFalse(host["skipTlsVerify"])
        self.assertEqual(host["caCertFile"], "/etc/ca/root.pem")
        self.assertIn(volume, pod(r)["volumes"])
        self.assertIn(mount, pod(r)["containers"][0]["volumeMounts"])

    def test_client_tls(self):
        mount = {"name": "tls", "mountPath": "/etc/tls", "readOnly": True}
        volume = {"name": "tls", "secret": {"secretName": "existing-client-tls"}}
        hosts = [dict(name="one", url="https://one.example.test", caCertFile="/etc/tls/ca.crt",
                      clientCertFile="/etc/tls/tls.crt", clientKeyFile="/etc/tls/tls.key"),
                 dict(name="two", url="https://two.example.test")]
        r = render(hosts=hosts, extraVolumes=[volume], extraVolumeMounts=[mount])
        self.assertEqual(config(r)["hosts"], [dict(host, skipTlsVerify=False) for host in hosts])
        self.assertIn(volume, pod(r)["volumes"])
        self.assertIn(mount, pod(r)["containers"][0]["volumeMounts"])

    def test_request_timeout(self):
        hosts = [dict(name="slow", url="https://slow", requestTimeoutSeconds=120),
                 dict(name="normal", url="http://normal"),
                 dict(name="default", url="https://default", requestTimeoutSeconds=0)]
        cfg = config(render(hosts=hosts))
        self.assertEqual(cfg["hosts"], [dict(host, skipTlsVerify=False) for host in hosts])
        for value in [-1, 1.5, False, "90s", "90", 4611686019]:
            with self.subTest(value=value):
                result = template({"hosts": [dict(hosts[0], requestTimeoutSeconds=value)]})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("hosts[0].requestTimeoutSeconds", result.stderr)

    def test_client_certificates(self):
        self.assertNotIn("Certificate", render())
        client = dict(name="cerebra-client", commonName="cerebra", issuerRef={"name": "selfsigned"})
        r = render(clientCertificates=[client])
        self.assertNotIn("Ingress", r)
        cert = r["Certificate"]
        self.assertEqual(cert["apiVersion"], "cert-manager.io/v1")
        self.assertEqual(cert["metadata"]["name"], "cerebra-client")
        self.assertEqual(cert["spec"], {
            "secretName": "cerebra-client", "commonName": "cerebra",
            "usages": ["digital signature", "client auth"],
            "issuerRef": {"kind": "ClusterIssuer", "name": "selfsigned"},
        })
        self.assertNotIn("clientCertificates", config(r))

        other = dict(name="east", secretName="east-client", commonName="operator",
                     issuerRef={"kind": "Issuer", "name": "east-ca"})
        result = template(dict(clientCertificates=[client, other],
                               ingress=dict(host="ui.example.test", clusterIssuer="ingress-ca")))
        self.assertEqual(result.returncode, 0, result.stderr)
        certs = {obj["metadata"]["name"]: obj["spec"] for obj in yaml.safe_load_all(result.stdout)
                 if obj and obj["kind"] == "Certificate"}
        self.assertEqual(set(certs), {"cerebra", "cerebra-client", "east"})
        self.assertEqual(certs["cerebra"]["dnsNames"], ["ui.example.test"])
        self.assertEqual(certs["cerebra-client"], cert["spec"])
        self.assertEqual(certs["east"]["secretName"], "east-client")
        self.assertEqual(certs["east"]["issuerRef"], other["issuerRef"])

    def test_invalid_client_certificates(self):
        client = dict(name="client", commonName="cerebra", issuerRef={"name": "search-ca"})
        for clients, reason in [
            ([{}], ".name is required"),
            ([dict(client, commonName="")], ".commonName is required"),
            ([dict(client, issuerRef=None)], ".issuerRef.name is required"),
            ([dict(client, issuerRef={"kind": "Unknown", "name": "ca"})], ".issuerRef.kind"),
            ([client, client], ".name conflicts"),
            ([client, dict(client, name="second", secretName="client")], ".secretName conflicts"),
            ([dict(client, name="cerebra")], ".name conflicts"),
            ([dict(client, secretName="cerebra-tls")], ".secretName conflicts"),
            ([dict(client, secretName="cerebra")], ".secretName conflicts"),
        ]:
            with self.subTest(clients=clients):
                result = template(dict(clientCertificates=clients,
                                       ingress=dict(host="ui.example.test", clusterIssuer="ingress-ca")))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(reason, result.stderr)

    def test_invalid_values(self):
        for values, reason in [
            ({"vpa": {"enabled": "false"}}, "vpa.enabled"),
            ({"vpa": {"enabled": True, "updatePolicy": {"updateMode": False}}}, "vpa.updatePolicy.updateMode"),
            ({"image": {"repository": ""}}, "image.repository"),
            ({"image": {"tag": "a/b"}}, "image.tag"),
            ({"auth": {"dex": {"issuer": "https://dex.example.test", "deployDexClient": False,
                               "clientId": "ci", "clientSecret": "test"}}}, "ingress.host"),
            ({"metrics": {"enabled": "false"}}, "metrics.enabled"),
            ({"metrics": {"podMonitor": {"enabled": "false"}}}, "metrics.podMonitor.enabled"),
            ({"hosts": [{"name": "one", "url": "https://demo:pass@one.example.test"}]}, "hosts[0].url"),
            ({"hosts": [{"name": "one", "url": "https://one", "clientCertFile": "/cert"}]}, "must be set together"),
            ({"hosts": [{"name": "one", "url": "https://one", "clientKeyFile": "/key"}]}, "must be set together"),
            ({"hosts": [{"name": "one", "url": "http://one", "clientCertFile": "/cert",
                         "clientKeyFile": "/key"}]}, "require an HTTPS URL"),
            ({"hosts": [{"name": "one", "url": "https://one.example.test"}],
              "auth": {"hostCredentials": {"one": {"username": "demo"}}}}, "auth.hostCredentials[one].password"),
            ({"auth": {"mode": "dex"}}, "auth.mode"),
            ({"auth": {"roles": {"ops": ["cluster:read"]}}}, "auth.roles"),
            ({"auth": {"dex": {"issuer": "https://dex.example.test", "groupRoles": {"ops": "admin"}}}}, "auth.dex.groupRoles"),
            ({"auth": {"basicUsers": [{"username": "a", "passwordHash": "h", "role": "admin"}]}}, "auth.basicUsers[0].role"),
            ({"hosts": [{"name": "one", "url": "https://one.example.test"}],
              "ingress": {"host": "ui.example.test"}, "auth": {"dex": {"issuer": "https://dex.example.test"}}}, "roleMapping.dexGroups"),
        ]:
            with self.subTest(reason=reason):
                result = template(values)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(reason, result.stderr)


if __name__ == "__main__":
    unittest.main()
