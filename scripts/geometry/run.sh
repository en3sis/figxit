#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
vm=${UTM_VM:-Kubuntu 26.04}
user=${UTM_USER:-$USER}
image=${GEOMETRY_IMAGE:-figxit-linux-build:native}
mkdir -p dist
out=$(mktemp -d "$PWD/dist/geometry.XXXXXXXX")
echo "Results in $out"

guest() {
    utmctl exec "$vm" --cmd /usr/sbin/runuser -u "$user" -- /bin/bash -ec "$1"
}

python3 -c 'from PIL import Image'
guest 'command -v gnome-shell; test -x "$HOME/.bun/bin/bun"; uname -m'
docker image inspect "$image" >/dev/null 2>&1 || docker build -t "$image" - <helper-linux/Dockerfile
docker run --rm --network none -v "$PWD:/src:ro" -v "$out:/out" "$image" bash -ec '
    cmake -S /src/helper-linux -B /tmp/build -DCMAKE_BUILD_TYPE=Release >/dev/null
    cmake --build /tmp/build --target figxit-helper -j4 >/dev/null
    strip /tmp/build/figxit-helper -o /out/figxit-helper'

work=$(guest 'mktemp -d /tmp/figxit-geometry.XXXXXXXX')
[[ $work =~ ^/tmp/figxit-geometry\.[a-zA-Z0-9]{8}$ ]]
trap 'guest "rm -rf -- $work"' EXIT
COPYFILE_DISABLE=1 tar --no-xattrs -czf - engine/src engine/package.json CHANGELOG.md shell/zsh helper-linux/{gnome,icons} scripts/geometry -C "$out" figxit-helper |
    utmctl file push "$vm" "$work/build.tgz"
guest "cd $work; tar xzf build.tgz; timeout 180 bash scripts/geometry/guest.sh"
utmctl file pull "$vm" "$work/results.tgz" | tar -xzf - -C "$out"
python3 scripts/geometry/check.py "$out"
