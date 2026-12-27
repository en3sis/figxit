#!/bin/bash
source "$(dirname "$0")/lib.sh"

home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
mkdir "$home/.ssh"
printf 'Host %s\n' PROD PROD-DB staging kara backup >"$home/.ssh/config"

export FIGXIT_ROOT=$PWD/$ROOT
[ -f "$ROOT/share/specs-registry" ] || bun run engine/scripts/fetch-specs.ts "$ROOT/share/specs-registry"
cd engine
HOME=$home bun run scripts/shots-inline.ts
for name in make git scripts; do cp "../internal/docs/img/inline/scene/$name.png" "../internal/docs/img/inline/scene/$name-dark.png" ../assets/; done
if [ "$(uname)" != Darwin ]; then exit; fi
cd ..
SIGN_ID=- scripts/build.sh helper
cd engine
HOME=$home bun run scripts/shots.ts
cp ../internal/docs/img/scene/make.png ../assets/ide-make.png
cp ../internal/docs/img/scene/make-dark.png ../assets/ide-make-dark.png
