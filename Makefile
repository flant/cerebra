VERSION ?= dev-$(shell git rev-parse --short HEAD 2>/dev/null || echo local)
FRONTEND := web/frontend
BUILDX := docker buildx build

CHECKS := go-vet frontend-lint go-test spec-test chart-test go-vulncheck npm-audit
.PHONY: test-all integration-tools compatibility-test cluster-test ui-test-shared
.PHONY: help build notices notices-check build-frontend lint test ui-test $(CHECKS)

help:
	@echo "make notices             Refresh third-party licenses and notices"
	@echo "make notices-check       Check the committed third-party notices"
	@echo "make build               Export the Linux binary with embedded UI to out/cerebra"
	@echo "make build-frontend      Export the UI to web/frontend/dist"
	@echo "make lint                Run Go vet, UI type checks and lint"
	@echo "make test                Run Go race tests and OpenSpec checks"
	@echo "make ui-test             Run Playwright and contrast checks in Docker"
	@echo "make chart-test          Run strict Helm lint and chart render tests"
	@echo "make compatibility-test  Test all supported backends or a subset via TARGETS"
	@echo "make cluster-test        Test three OpenSearch nodes and two Cerebra replicas"
	@echo "make go-vulncheck        Check reachable Go vulnerabilities"
	@echo "make npm-audit           Audit frontend dependencies including dev packages"
	@echo "make test-all            Run lint and every test suite"
ifneq ($(wildcard local/Makefile),)
	@echo "make up / make down      Start or stop the local Compose stack"
endif

build:
	$(BUILDX) --target binaries $(if $(PLATFORM),--platform $(PLATFORM)) \
		$(if $(FRONTEND_DIST),--build-context frontend-dist="$(FRONTEND_DIST)") \
		--build-arg VERSION="$(VERSION)" --output type=local,dest=out .

notices:
	$(BUILDX) --target notices --output type=local,dest=. .

notices-check:
	$(BUILDX) --target notices --output type=local,dest=out/notices .
	cmp THIRD_PARTY_NOTICES out/notices/THIRD_PARTY_NOTICES || { echo "Run make notices"; exit 1; }

build-frontend:
	$(BUILDX) --target frontend-dist --output type=local,dest=$(FRONTEND)/dist .

lint: go-vet frontend-lint

test: go-test spec-test

test-all: notices-check lint test chart-test compatibility-test cluster-test ui-test-shared

ui-test-shared: integration-tools
ui-test-shared: export E2E_DIST := $(CURDIR)/out/frontend
ui-test-shared: export E2E_SKIP_BUILD := 1

# Build once per invocation. Both suites use disposable Docker networks.
integration-tools:
	$(BUILDX) --target integration-tools --output type=local,dest=out .

compatibility-test: integration-tools
	python3 scripts/test-compatibility.py --bin-dir out/integration $(TARGETS)

cluster-test: integration-tools
	bash scripts/test-cluster.sh

# Reuse dependencies, but always execute the requested check.
$(CHECKS):
	$(BUILDX) --target $@ --no-cache-filter $@ --output type=cacheonly --progress=plain .

ui-test ui-test-shared:
	E2E_STRICT=1 E2E_STRICT_TYPES="page-overflow-x,interactive-overlap,interactive-touching,covered,\
	touch-target,offscreen-floating,tooltip-clipped,truncated-identity,nowrap-violated,error-state,assertion" \
	$(FRONTEND)/e2e/run.sh

ifneq ($(wildcard local/Makefile),)
.PHONY: up down check-version
up down check-version:
	$(MAKE) -C local $@
endif
