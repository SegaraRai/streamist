# syntax=docker/dockerfile:1.7
ARG DEBIAN_IMAGE=debian:trixie-slim@sha256:020c0d20b9880058cbe785a9db107156c3c75c2ac944a6aa7ab59f2add76a7bd

# Every codec is compiled into the binary: pure Rust decoders, plus libopus, libsoxr, WavPack,
# libaom, libde265 and libheif built from the sources vendored under crates/media-sys.
FROM --platform=$BUILDPLATFORM rust:1.97.1-bookworm@sha256:77fac8b98f9f46062bb680b6d25d5bcaabfc400143952ebc572e924bcbedc3fa AS rust-builder
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends cmake nasm \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
# The Tauri host is a workspace member. Cargo only needs its manifest and targets to load the
# workspace, so stub them instead of copying the app.
COPY apps/native/src-tauri/Cargo.toml ./apps/native/src-tauri/
RUN mkdir -p apps/native/src-tauri/src \
    && touch apps/native/src-tauri/src/lib.rs apps/native/src-tauri/src/main.rs
RUN cargo build --locked --release -p streamist-transcoder

FROM $DEBIAN_IMAGE AS runtime
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates libgcc-s1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 streamist \
    && useradd --system --uid 10001 --gid streamist --home-dir /nonexistent --shell /usr/sbin/nologin streamist
COPY --from=rust-builder /build/target/release/streamist-transcoder /usr/local/bin/streamist-transcoder
USER 10001:10001
ENV BIND_ADDR=0.0.0.0:8080 \
    RUST_LOG=streamist_transcoder=info,tower_http=info
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["streamist-transcoder", "healthcheck"]
ENTRYPOINT ["streamist-transcoder"]
