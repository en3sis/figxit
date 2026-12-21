#!/bin/bash
source "$(dirname "$0")/lib.sh"

host=${VM:-omarchy}
dir=figxit-dev

if [ "${1:-}" = release ]; then
  case $(ssh "$host" uname -m) in
    aarch64) arch=arm64 ;;
    *) arch=amd64 ;;
  esac
  ARCHS=$arch scripts/linux.sh >/dev/null
  rsync -a --delete dist/linux-release/ "$host:figxit-release/"
  echo "Copied a $(version) build to $host:~/figxit-release. In the VM, run:"
  echo '  FIGXIT_BASE_URL=file://$HOME/figxit-release sh ~/figxit-release/get.sh'
  echo "To test figxit update, raise the version in engine/package.json, run make vm-release again, then in the VM:"
  echo '  FIGXIT_BASE_URL=file://$HOME/figxit-release figxit update'
  exit 0
fi

rsync -a --delete --exclude=.git --exclude=.env --exclude=.claude --exclude=.DS_Store --exclude=internal \
  --exclude=node_modules --exclude=dist --exclude=helper/.build --exclude=helper-linux/build \
  ./ "$host:$dir/"
ssh "$host" "cd ~/$dir/engine && bun install"
echo "Synced to $host:~/$dir. In the VM, run:"
echo "  cd ~/$dir && make dev"
echo "and in a second terminal there:"
echo "  make -C ~/$dir shell"
