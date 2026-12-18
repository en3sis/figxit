#!/bin/bash
set -euo pipefail
app=${1:?Usage: bundle.sh path/to/Figxit.app}
helper=$app/Contents/MacOS/figxit-helper
frameworks=$app/Contents/Frameworks
plugins=$app/Contents/PlugIns
qt=/usr/lib/$(gcc -dumpmachine)/qt6/plugins

system='^(ld-linux.*|linux-vdso.*|lib(c|m|dl|pthread|rt|resolv|util|stdc\+\+|gcc_s)|libGL|libGLX|libGLdispatch|libEGL|libgbm|libdrm|libwayland-.*|libxkbcommon.*|libX11.*|libxcb.*|libdbus-1|libsystemd|libudev|libfontconfig|libfreetype|libharfbuzz|libz|libzstd|libexpat|libpng16|libglib-2\.0|libgobject-2\.0|libgio-2\.0|libgmodule-2\.0|libgthread-2\.0|libproxy|libssl|libcrypto|libgssapi_krb5|libselinux|libmount|libpcre2-8|libffi)\.so'

rm -rf "$frameworks" "$plugins"
mkdir -p "$frameworks" "$plugins/platforms"
cp "$qt/platforms/libqwayland.so" "$plugins/platforms/"
for dir in wayland-decoration-client wayland-graphics-integration-client wayland-shell-integration; do
  if [ -d "$qt/$dir" ] && [ -n "$(ls -A "$qt/$dir")" ]; then cp -r "$qt/$dir" "$plugins/"; fi
done

objects=("$helper")
while IFS= read -r -d '' plugin; do objects+=("$plugin"); done < <(find "$plugins" -name '*.so' -print0)
declare -A seen
queue=("${objects[@]}")
while [ ${#queue[@]} -gt 0 ]; do
  object=${queue[0]}
  queue=("${queue[@]:1}")
  needed=$(objdump -p "$object" | awk '$1 == "NEEDED" { print $2 }')
  while read -r name path; do
    if [[ $name =~ $system ]] || [ -n "${seen[$name]:-}" ]; then continue; fi
    if ! grep -qxF "$name" <<<"$needed"; then continue; fi
    seen[$name]=1
    cp -L "$path" "$frameworks/$name"
    queue+=("$path")
  done < <(ldd "$object" | awk '$2 == "=>" && $3 ~ /^\// { print $1, $3 }')
done
missing=$(LD_LIBRARY_PATH=$frameworks ldd "${objects[@]}" | grep "not found" || true)
if [ -n "$missing" ]; then
  echo "bundle.sh: missing libraries: $missing" >&2
  exit 1
fi
du -sh "$frameworks" "$plugins"
