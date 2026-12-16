#!/usr/bin/env bash
# Run only disposable services. No host ports or application image build.
set -euo pipefail
cd "$(dirname "$0")/.."
project="cerebra-cluster-$(openssl rand -hex 6)"
tmp=$(mktemp -d)
export CI_CERTS="$tmp/certs"
compose=(docker compose -p "$project" -f tests/cluster/compose.yaml)
cleanup() {
  local status=0
  "${compose[@]}" down -v || status=$?
  rm -rf -- "$tmp"
  return "$status"
}
trap cleanup EXIT
# Keep the CA key outside the directory mounted by the nodes.
mkdir "$CI_CERTS"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=cerebra-ci-ca \
  -keyout "$tmp/ca.key" -out "$CI_CERTS/root-ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj /C=US/ST=Test/L=Test/O=cerebra-dev/CN=opensearch \
  -addext "subjectAltName=DNS:opensearch,DNS:opensearch-1,DNS:opensearch-2,DNS:opensearch-3" \
  -keyout "$CI_CERTS/node-key.pem" -out "$tmp/node.csr" 2>/dev/null
openssl x509 -req -in "$tmp/node.csr" -CA "$CI_CERTS/root-ca.pem" -CAkey "$tmp/ca.key" \
  -days 1 -copy_extensions copy -out "$CI_CERTS/node.pem"
chmod 644 "$CI_CERTS"/*.pem
"${compose[@]}" up --no-build -d opensearch-1 opensearch-2 opensearch-3
network="${project}_cerebra"
docker run --rm --network "$network" -v "$CI_CERTS/root-ca.pem:/ca.pem:ro" curlimages/curl:latest \
  --silent --show-error --fail --retry 45 --retry-delay 3 --retry-all-errors --max-time 10 \
  --cacert /ca.pem -u 'admin:Cerebra-CI-Only!42' \
  'https://opensearch:9200/_cluster/health?wait_for_nodes=3&wait_for_status=green&wait_for_no_relocating_shards=true&timeout=5s'

docker run --rm --network "$network" -v "$PWD/out/integration:/tests:ro" \
  -v "$CI_CERTS/root-ca.pem:/etc/cerebra/ca/root-ca.pem:ro" \
  -v "$PWD/tests/cluster/replicas.yaml:/replicas.yaml:ro" \
  -e CEREBRA_STORAGE_COMPOSE_TEST=1 -e CEREBRA_STORAGE_USER=admin -e CEREBRA_STORAGE_PASSWORD='Cerebra-CI-Only!42' \
  -e E2E_COMPOSE_REPLICAS=1 -e E2E_COMPOSE_USER=admin -e E2E_COMPOSE_PASSWORD='Cerebra-CI-Only!42' \
  -e CEREBRA_AUTH_SESSION_SECRET="$(openssl rand -hex 32)" \
  alpine:3.25 sh -ec '
    for port in 5173 5174; do
      printf "port: %s\nhealthPort: %s\n" "$port" "$((port + 3000))" > "/tmp/$port.yaml"
      cat /replicas.yaml >> "/tmp/$port.yaml"
      /tests/cerebra-integration -config "/tmp/$port.yaml" &
    done
    /tests/storage.test -test.v -test.run "^TestCompose"
    /tests/httpapi.test -test.v -test.run "^TestCompose"
  '
