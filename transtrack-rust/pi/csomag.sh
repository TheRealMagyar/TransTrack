#!/bin/sh
# A Pi-re másolható csomag elkészítése: transtrack-pi.tar.gz. Kell hozzá: pip install ziglang cargo-zigbuild
set -eu
cd "$(dirname "$0")"
rustup target add aarch64-unknown-linux-gnu armv7-unknown-linux-gnueabihf
# A 2.28-as glibc a Raspberry Pi OS Buster változata óta megvan.
(cd .. && cargo zigbuild --release --target aarch64-unknown-linux-gnu.2.28 --target armv7-unknown-linux-gnueabihf.2.28)
forditas="${CARGO_TARGET_DIR:-../target}"
mappa=$(mktemp -d)
trap 'rm -r "$mappa"' EXIT
mkdir "$mappa/transtrack-pi"
install -m 755 "$forditas/aarch64-unknown-linux-gnu/release/transtrack" "$mappa/transtrack-pi/transtrack-arm64"
install -m 755 "$forditas/armv7-unknown-linux-gnueabihf/release/transtrack" "$mappa/transtrack-pi/transtrack-armhf"
cp telepit.sh transtrack.service transtrack.env README.md "$mappa/transtrack-pi/"
tar -C "$mappa" --owner=0 --group=0 -czf transtrack-pi.tar.gz transtrack-pi
echo "Kész: $(pwd)/transtrack-pi.tar.gz"
