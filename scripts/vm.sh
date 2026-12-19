#!/bin/bash
source "$(dirname "$0")/lib.sh"

host=${VM:-omarchy}
dir=figxit-dev

rsync -a --delete --exclude=.git --exclude=.env --exclude=.claude --exclude=.DS_Store --exclude=internal \
  --exclude=node_modules --exclude=dist --exclude=helper/.build --exclude=helper-linux/build \
  ./ "$host:$dir/"
ssh "$host" "cd ~/$dir/engine && bun install"
echo "Synced to $host:~/$dir. In the VM, run:"
echo "  cd ~/$dir && make dev"
echo "and in a second terminal there:"
echo "  make -C ~/$dir shell"
