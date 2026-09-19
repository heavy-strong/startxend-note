#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build/iOSModuleCache build/ios
sdk=$(xcrun --sdk iphoneos --show-sdk-path)
xcrun --sdk iphoneos swiftc -sdk "$sdk" -target arm64-apple-ios17.0 \
  -module-cache-path .build/iOSModuleCache \
  -o build/ios/Folio Folio/*.swift
printf 'iOS compile and link passed (unsigned executable; install through Xcode).\n'
