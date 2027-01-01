#!/usr/bin/env bash
# Starts a Core bundle for Linux as a plain user in a container without a network, on the oldest
# system that Koda serves with it: Debian 11 for glibc and Alpine 3.20 for musl.
#   smoke.sh <archive> [a Node for Linux x64, which only `portable` needs]
set -euo pipefail
archive=$(realpath "$1")
target=$(basename "$archive" .tar.gz | sed -E 's/^koda-core-[0-9.]+(-beta\.[0-9]+)?-//')
debian=debian:11-slim@sha256:e5b6442dd2e9684cf5e87d8338b5968f3b348636fc0be6d7850a381e3731a2bd
alpine=alpine:3.20@sha256:d9e853e87e55526f6b2917df91a2115c36dd7c696a35be12163d44e6e2a4b6bc
extra=()
case $target in
  linux-musl-*) image=$alpine ;;
  portable) image=$debian extra=(-v "$(realpath "$2"):/usr/local/bin/node:ro") ;;
  *) image=$debian ;;
esac
case $target in *-arm64) platform=linux/arm64 ;; *) platform=linux/amd64 ;; esac
docker run --rm --platform "$platform" --network none --user 1234:1234 --read-only \
  --tmpfs /tmp:exec,size=2g -e HOME=/tmp -v "$archive:/bundle.tar.gz:ro" \
  -v "$(dirname "$(realpath "$0")")/start.sh:/start.sh:ro" "${extra[@]}" \
  "$image" sh /start.sh /bundle.tar.gz "$target"
