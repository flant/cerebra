# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM node:26.15-alpine AS frontend-deps
WORKDIR /src/web/frontend
COPY web/frontend/package.json web/frontend/package-lock.json ./

FROM frontend-deps AS npm-audit
RUN npm audit --package-lock-only --include=dev --audit-level=high

FROM frontend-deps AS frontend-src
RUN npm ci --no-audit --no-fund
COPY web/frontend/ ./

FROM frontend-src AS frontend
RUN npm run build

FROM scratch AS frontend-dist
COPY --from=frontend /src/web/frontend/dist/ /

FROM frontend-src AS frontend-lint
RUN ./node_modules/.bin/tsc -b && npm run e2e:typecheck && npm run lint

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS go-deps
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

FROM go-deps AS go-src
COPY cmd/ cmd/
COPY internal/ internal/
COPY web/embed.go web/

FROM go-src AS notices-build
RUN apk add --no-cache python3
COPY scripts/go-checks.json scripts/notices.py scripts/
RUN --mount=type=bind,from=frontend-src,source=/src/web/frontend,target=/src/web/frontend \
    python3 scripts/notices.py > /THIRD_PARTY_NOTICES

FROM scratch AS notices
COPY --from=notices-build /THIRD_PARTY_NOTICES /

FROM go-src AS backend
COPY --from=frontend-dist / web/frontend/dist/
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
    -ldflags "-X main.version=${VERSION}" -o /out/cerebra ./cmd/cerebra

# Export the same binaries as release assets without running foreign code.
FROM scratch AS binaries
COPY --from=backend /out/cerebra /cerebra
COPY LICENSE THIRD_PARTY_NOTICES /

# Checks run on the builder platform and never enter the runtime image.
FROM backend AS integration-build
ENV CGO_ENABLED=0
RUN --mount=type=cache,target=/root/.cache/go-build \
    go test -trimpath -tags integration -c -o /tests/check ./internal/integration && \
    go test -trimpath -tags compose -c -o /tests/ ./internal/httpapi ./internal/storage

FROM scratch AS integration-tools
COPY --from=backend /out/cerebra /integration/cerebra-integration
COPY --from=integration-build /tests/ /integration/
COPY --from=frontend-dist / /frontend/

FROM go-deps AS go-checks
RUN apk add --no-cache gcc musl-dev
COPY --from=go-src /src/ ./
COPY web/frontend/index.html web/frontend/
COPY scripts/go-checks.json scripts/
ENV GOFLAGS=-overlay=scripts/go-checks.json

FROM go-deps AS govulncheck-tool
RUN --mount=type=cache,target=/root/.cache/go-build \
    go install golang.org/x/vuln/cmd/govulncheck@v1.11.0

FROM go-checks AS go-vulncheck
COPY --from=govulncheck-tool /go/bin/govulncheck /go/bin/
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 govulncheck ./...

FROM go-checks AS go-vet
RUN --mount=type=cache,target=/root/.cache/go-build go vet -tags integration,compose ./...

FROM go-checks AS go-test
COPY monitoring/cerebra.json monitoring/
RUN --mount=type=cache,target=/root/.cache/go-build go test -race -count=1 ./...

FROM --platform=$BUILDPLATFORM python:3.15-alpine AS spec-test
WORKDIR /src
COPY cmd/ cmd/
COPY internal/ internal/
COPY web/frontend/e2e/ web/frontend/e2e/
COPY openspec/specs/ openspec/specs/
COPY tests/*.py tests/
RUN python3 tests/test_specs.py

FROM --platform=$BUILDPLATFORM alpine/helm:3.22.2 AS chart-tools
RUN apk add --no-cache python3 py3-yaml
WORKDIR /src

FROM chart-tools AS chart-test
COPY .helm/ .helm/
COPY tests/test_chart.py tests/
RUN helm lint .helm --strict && python3 tests/test_chart.py -v

FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=binaries /cerebra /usr/local/bin/cerebra
COPY --from=binaries /LICENSE /THIRD_PARTY_NOTICES /usr/share/doc/cerebra/
ENTRYPOINT ["/usr/local/bin/cerebra"]
CMD ["-config", "/etc/cerebra/config.yaml"]
