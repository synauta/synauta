#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
cd "$(dirname "$0")"
mkdir -p dist
go build -trimpath -o dist/probe ./probe
GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o dist/viewer.wasm ./viewer
cp -f "$(go env GOROOT)/lib/wasm/wasm_exec.js" dist/
cp -f "$(go env GOROOT)/LICENSE" dist/LICENSE-Go
go build -trimpath -o dist/session ./session
