# syntax=docker/dockerfile:1
# The converter (INF-19, docs/web-documents.md): reads documents for the web server, closed off. The image holds this program,
# poppler and pandoc with the libraries they need, and fonts: no shell, no package manager, nothing else.
# Images by digest, Debian's packages as they were on one day (its signed snapshots). To take in security updates, move the
# day. What was checked about these versions: the ticket's log.
FROM golang:1.26-trixie@sha256:b2c8c53becd3d01a624909c470eb30447fd04bbdd6785b24dfc6ec9842f73045 AS go
WORKDIR /src
COPY go.mod *.go ./
RUN test -z "$(gofmt -l .)" && go vet ./... && CGO_ENABLED=0 GOTOOLCHAIN=local go build -trimpath -ldflags="-s -w" -o /convert .

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS programs
ARG DAY=20261223T000000Z
RUN printf 'Types: deb\nURIs: http://snapshot.debian.org/archive/debian/%s\nSuites: trixie trixie-updates\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.pgp\nCheck-Valid-Until: no\n\nTypes: deb\nURIs: http://snapshot.debian.org/archive/debian-security/%s\nSuites: trixie-security\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.pgp\nCheck-Valid-Until: no\n' "$DAY" "$DAY" > /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Retries=5 update \
 && apt-get -o Acquire::Retries=5 install -y --no-install-recommends poppler-utils poppler-data pandoc fonts-urw-base35 fonts-dejavu-core fontconfig
COPY clean.lua collect.sh /build/
COPY --from=go /convert /usr/bin/convert
RUN sh /build/collect.sh /image

FROM scratch AS runtime
COPY --from=programs /image/ /
# An account that nothing else on the machine has.
USER 10015:10015
EXPOSE 8492
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD ["/usr/bin/convert", "health"]
CMD ["/usr/bin/convert", "serve"]
