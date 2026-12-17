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
# Keep the REST client key off the nodes and use a DN outside admin_dn and nodes_dn.
client="$tmp/client"
mkdir "$client"
cp "$CI_CERTS/root-ca.pem" "$client/"
openssl req -newkey rsa:2048 -nodes -subj /CN=cerebra-ci-client -addext "extendedKeyUsage=clientAuth" \
  -keyout "$client/client-key.pem" -out "$tmp/client.csr" 2>/dev/null
openssl x509 -req -in "$tmp/client.csr" -CA "$client/root-ca.pem" -CAkey "$tmp/ca.key" \
  -days 1 -copy_extensions copy -out "$client/client.pem"
"${compose[@]}" up --no-build -d opensearch-1 opensearch-2 opensearch-3
network="${project}_cerebra"
probe=(docker run --rm --network "$network" --user "$(id -u):$(id -g)" -v "$client:/tls:ro"
  curlimages/curl:latest --cacert /tls/root-ca.pem -u 'admin:Cerebra-CI-Only!42' --max-time 10)
"${probe[@]}" --cert /tls/client.pem --key /tls/client-key.pem \
  --silent --show-error --fail --retry 45 --retry-delay 3 --retry-all-errors \
  'https://opensearch:9200/_cluster/health?wait_for_nodes=3&wait_for_status=green&wait_for_no_relocating_shards=true&timeout=5s'

# Even an HTTP 401 would mean the TLS handshake accepted the missing certificate.
if "${probe[@]}" --silent --show-error --output /dev/null https://opensearch:9200/; then
  echo "OpenSearch accepted a connection without a client certificate" >&2
  exit 1
else
  case $? in
    35|56) echo "OpenSearch rejected the connection without a client certificate" ;;
    *) exit 1 ;;
  esac
fi

docker run --rm --network "$network" -v "$PWD/out/integration:/tests:ro" \
  -v "$client:/etc/cerebra/ca:ro" \
  -v "$PWD/tests/cluster/replicas.yaml:/replicas.yaml:ro" \
  -e CEREBRA_STORAGE_CLIENT_CERT=/etc/cerebra/ca/client.pem -e CEREBRA_STORAGE_CLIENT_KEY=/etc/cerebra/ca/client-key.pem \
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
