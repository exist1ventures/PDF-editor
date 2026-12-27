#!/bin/bash
# Builds and ad-hoc signs the app, then puts it in release/PDF-Editor-macOS-<arch>.dmg next to an Applications link.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build:app
STAGE="$(mktemp -d)"
ditto "src-tauri/target/release/bundle/macos/PDF 편집.app" "$STAGE/PDF 편집.app"
ln -s /Applications "$STAGE/Applications"
mkdir -p release
hdiutil create -volname "PDF 편집" -srcfolder "$STAGE" -format UDZO -ov "release/PDF-Editor-macOS-$(uname -m).dmg"
