# syntax=docker/dockerfile:1
# The voice that reads answers aloud, closed off (INF-26, docs/read-aloud.md). Everything is pinned and in the image; nothing is
# fetched while it runs. What was checked about these files, and how: the ticket's log. For ARM only, like the server it runs on:
# another machine needs the other two wheels, with their own checksums from PyPI.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS base
# Debian's packages as they were on one day (its signed snapshots). To take in security updates, move the day.
ARG DAY=20261223T000000Z
RUN printf 'Types: deb\nURIs: http://snapshot.debian.org/archive/debian/%s\nSuites: trixie trixie-updates\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.pgp\nCheck-Valid-Until: no\n\nTypes: deb\nURIs: http://snapshot.debian.org/archive/debian-security/%s\nSuites: trixie-security\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.pgp\nCheck-Valid-Until: no\n' "$DAY" "$DAY" > /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Retries=5 update \
 && apt-get -o Acquire::Retries=5 install -y --no-install-recommends python3 espeak-ng \
 && rm -rf /var/lib/apt/lists/*

FROM base AS parts
WORKDIR /parts
ADD --checksum=sha256:54d02baff2df38777b4c3cc7af326406fe8b8a48f54720f4c446d2d327920a79 https://files.pythonhosted.org/packages/96/c7/26be6be3ebe42597a521645a7bb18701ce0716af87af0cd2c9281d2e84a5/onnxruntime-1.32.0-cp313-cp313-manylinux_2_28_aarch64.whl /wheels/
ADD --checksum=sha256:ae2b8285d0b4eed24739c3ca9ec0fa424a0247489c01e1d5fe2815a599e11d33 https://files.pythonhosted.org/packages/57/06/de83b859944409bb9058bc6110581a3d7fc1f54d6df1222744911d7f6b19/numpy-2.5.5-cp313-cp313-manylinux_2_27_aarch64.manylinux_2_28_aarch64.whl /wheels/
# The model (Kokoro-82M, 8-bit) and the voices, whose numbers are the same as in the official files.
ARG ONNX=https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231
ADD --checksum=sha256:fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478 ${ONNX}/onnx/model_quantized.onnx model/
ADD --checksum=sha256:d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b ${ONNX}/voices/af_heart.bin model/
ADD --checksum=sha256:f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b ${ONNX}/voices/af_bella.bin model/
ADD --checksum=sha256:cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a ${ONNX}/voices/af_nicole.bin model/
ADD --checksum=sha256:669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73 ${ONNX}/voices/bf_emma.bin model/
ADD --checksum=sha256:1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1 ${ONNX}/voices/am_michael.bin model/
# Its "vocab": the number of each sound.
ADD --checksum=sha256:5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f https://huggingface.co/hexgrad/Kokoro-82M/resolve/f3ff3571791e39611d31c381e3a41a3af07b4987/config.json model/
COPY filter.py ./
RUN mkdir packages && for w in /wheels/*.whl; do python3 -I -m zipfile -e "$w" packages; done \
 && python3 -I filter.py filter.bpf \
 && python3 -I -m compileall -q packages \
 && chmod -R a+rX . && rm filter.py

FROM base AS runtime
WORKDIR /app
COPY --from=parts /parts/ /app/
COPY box.sh serve.py words.py speak.py /app/
# An account that nothing else on the machine has.
USER 10016:10016
# onnxruntime reports how it's used, also on Linux since 2026; not here (and there is no way out).
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 ORT_DISABLE_TELEMETRY=1
EXPOSE 8494
CMD ["python3", "/app/serve.py"]
