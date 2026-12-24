#!/bin/sh
# Xcode runs this before compiling the app: builds the Rust library for the device or the simulator.
set -e
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
command -v cargo >/dev/null || { echo "error: Hiányzik a Rust. Telepítsd innen: https://rustup.rs"; exit 1; }
target=aarch64-apple-ios
[ "$PLATFORM_NAME" = iphonesimulator ] && target=aarch64-apple-ios-sim
command -v rustup >/dev/null && { rustup target list --installed | grep -qx "$target" || rustup target add "$target"; }
cd "$SRCROOT/../core"
# Build scripts inside the library run on the Mac, so they must not see the phone's SDK.
env -u SDKROOT IPHONEOS_DEPLOYMENT_TARGET="$IPHONEOS_DEPLOYMENT_TARGET" cargo rustc --release --lib --crate-type staticlib --target "$target" --target-dir "$SRCROOT/../core/target"
mkdir -p "$BUILT_PRODUCTS_DIR"
cp "target/$target/release/libtranstrack.a" "$BUILT_PRODUCTS_DIR/libtranstrack.a"
