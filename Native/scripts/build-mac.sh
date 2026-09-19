#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build/Folio.app/Contents/MacOS .build/ModuleCache
sdk=$(xcrun --sdk macosx --show-sdk-path)
xcrun swiftc -sdk "$sdk" -target "$(uname -m)-apple-macos14.0" \
  -module-cache-path .build/ModuleCache -O \
  -o build/Folio.app/Contents/MacOS/Folio Folio/*.swift
cp Folio/MacInfo.plist build/Folio.app/Contents/Info.plist
codesign --force --sign - build/Folio.app
printf 'Built: %s/build/Folio.app\n' "$PWD"
