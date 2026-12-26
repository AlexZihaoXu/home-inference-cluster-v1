# syntax=docker/dockerfile:1
# Python for the chat, closed off (INF-20, docs/python.md). Everything is pinned and in the image; nothing is fetched while
# it runs. What was checked about these versions, and how: the ticket's log.
FROM denoland/deno:bin-2.9.9@sha256:74bca2de49326b26819757c96ba4f88a1dc38e4e63e02793a34891a5f5e704b9 AS deno

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base
COPY --from=deno /deno /usr/bin/deno
# The same as in Deno's release on GitHub, for either machine.
RUN echo "$(case "$(uname -m)" in aarch64) echo f09244447cc8b457198f4979fd1533b7ad6d65816ac5260aecbe8d1d508e12a5;; x86_64) echo db2a5857522380eb5181819a52be76d0d2dec03145873e0da95a322bf9ebd730;; esac)  /usr/bin/deno" | sha256sum -c

FROM base AS parts
WORKDIR /build
ARG PYODIDE=314.0.8
ADD --checksum=sha256:9a52704e0ae5b07aaacb8e4fed9f1658e8024694a078695ea45ac79dee4cefcb https://registry.npmjs.org/pyodide/-/pyodide-${PYODIDE}.tgz pyodide.tgz
COPY packages.ts pack.ts filter.ts imports.json nothing.ts ./
RUN mkdir pyodide \
 && tar -xzf pyodide.tgz --no-same-owner --strip-components=1 -C pyodide package/pyodide.mjs package/pyodide.asm.mjs package/pyodide.asm.wasm package/python_stdlib.zip package/pyodide-lock.json \
 && deno run --no-config --allow-read=pyodide --allow-write=pyodide --allow-net=cdn.jsdelivr.net,files.pythonhosted.org packages.ts pyodide "$PYODIDE" \
 && deno run --no-config --import-map=imports.json --no-remote --no-npm --allow-read=/build --allow-write=/build --allow-env pack.ts \
 && rm -r pyodide/*.whl pyodide/pypi \
 && deno run --no-config --allow-write=. filter.ts filter.bpf \
 && chmod -R a+rX .

FROM base AS runtime
WORKDIR /app
COPY --from=parts /build/pyodide/ /app/pyodide/
COPY --from=parts /build/filter.bpf /build/site.bin /build/site.json /app/
COPY box.sh box.ts box.py run.ts imports.json nothing.ts /app/
# An account that nothing else on the machine has.
USER 10014:10014
ENV DENO_NO_UPDATE_CHECK=1 DENO_NO_PROMPT=1
EXPOSE 8493
CMD ["deno", "run", "--no-config", "--no-remote", "--no-npm", "--no-code-cache", "--allow-net=0.0.0.0:8493", "--allow-run=/app/box.sh", "/app/run.ts"]
