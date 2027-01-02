-include .env

SIGN_ID ?= -
BUMP ?= patch

export SIGN_ID NOTARY_PROFILE

.DEFAULT_GOAL := help
.PHONY: test-geometry help dev shell vm vm-release test e2e outside outside-linux smoke stop clean build install dmg mac linux assets

help: ## List the commands
	@awk 'BEGIN {FS = ":.*## "} /^##@/ {printf "\n%s\n", substr($$0, 5)} /^[a-z0-9-]+:.*## / {printf "  make %-14s %s\n", $$1, $$2}' $(filter-out .env,$(MAKEFILE_LIST))

##@ Develop

dev: ## Run the engine from source, with reload. Builds and opens the helper only when ui = ide. Ctrl-C stops both
	@scripts/dev.sh

shell: ## Open a zsh (or SH=bash) that loads this tree's shell scripts, with no change to your dotfiles
	@scripts/shell.sh $(SH)

vm: ## Copy the tree to ~/figxit-dev on the VM (VM=omarchy) and run bun install there
	@scripts/vm.sh

vm-release: ## Build the Linux release and copy it to ~/figxit-release on the VM, to install as a user would
	@scripts/vm.sh release

test-geometry: ## Check IDE-style popup placement in the UTM Kubuntu VM
	@bash scripts/geometry/run.sh

test: ## Run the unit tests
	cd engine && bun test
	cd helper && xcrun swift test

e2e: ## Run the end-to-end test for zsh, bash, and fish, with and without tmux geometry, all at the same time
	@cd engine && logs=$$(mktemp -d) && pids= && \
	for shell in zsh bash fish; do for plain in "" 1; do \
		FIGXIT_E2E_SHELL=$$shell FIGXIT_E2E_PLAIN=$$plain bun run test/e2e.ts >$$logs/$$shell$$plain.log 2>&1 & pids="$$pids $$!"; \
	done; done; \
	status=0; for pid in $$pids; do wait $$pid || status=1; done; \
	cat $$logs/*.log; rm -rf $$logs; exit $$status

outside: ## Install a local macOS release in an empty home with curl | sh and check setup, the list, update and uninstall
	@scripts/outside.sh

outside-linux: ## The same in an ubuntu:26.04 container
	@scripts/outside.sh --linux

smoke: ## Build Figxit, then test the built figxit command
	@SIGN_ID=- scripts/build.sh
	cd engine && bun run test/bundle.ts

stop: ## Stop the helper and the engine of dist/figxit. The installed Figxit keeps running
	@pkill -f "^$(CURDIR)/dist/figxit/(bin/figxit-engine|FigxitHelper.app/Contents/MacOS/figxit-helper)( |$$)"; true

clean: stop ## Remove the build output. Released versions in dist/Figxit-<version>/ stay
	rm -rf dist/figxit dist/Figxit.app dist/Figxit.dmg dist/dmg dist/feed dist/specs helper/.build

##@ Build

build: ## Build dist/figxit: bin/figxit-engine, share/, and on macOS FigxitHelper.app. Signed with SIGN_ID from .env, or ad hoc
	@scripts/build.sh

install: ## Build, then install into ~/.local/lib/figxit and link ~/.local/bin/figxit, as get.sh does
	@if [ "$$(uname)" = Darwin ]; then scripts/build.sh && bash install/install.sh --from dist/figxit; else helper-linux/install.sh; fi

dmg: build ## Build dist/Figxit.dmg: the last Sparkle update, which moves the old Figxit.app to ~/.local/lib/figxit
	@scripts/bridge.sh
	@scripts/dmg.sh

mac: build ## Build dist/mac-release: figxit-macos.tar.gz and get.sh, which install and update Figxit, and their SHA256SUMS. Notarized when SIGN_ID is set
	@scripts/mac.sh

linux: ## Build the Linux archives and SHA256SUMS in dist/linux-release, with Docker
	@scripts/linux.sh

assets: ## Put the macOS and Linux builds in dist/release with one SHA256SUMS, as a release publishes them
	@scripts/assets.sh

-include internal/local.mk
