# syntax=docker/dockerfile:1.7

# Every codec is compiled into the binary: pure Rust decoders, plus libopus, libsoxr, WavPack,
# libaom, libde265 and libheif built from the sources vendored under crates/media-sys.
FROM --platform=$BUILDPLATFORM rust:1.100.1-trixie@sha256:df62ac7989cb1de3fe91497ed50fdb5148534baafcb75bdabef0a5f7b965f7a2 AS rust-builder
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

# Distroless: glibc, libstdc++ (libheif and libde265 are C++) and CA certificates, no shell or
# package manager. Built on the same Debian release as the builder above.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd AS runtime
COPY --from=rust-builder /build/target/release/streamist-transcoder /usr/local/bin/streamist-transcoder
ENV BIND_ADDR=0.0.0.0:8080 \
    RUST_LOG=streamist_transcoder=info,tower_http=info
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["streamist-transcoder", "healthcheck"]
ENTRYPOINT ["streamist-transcoder"]
