-include .env

SIGN_ID ?= -
BUMP ?= patch

export SIGN_ID NOTARY_PROFILE

.DEFAULT_GOAL := help
.PHONY: help dev shell vm test e2e smoke stop clean build dmg mac linux

help: ## List the commands
	@awk 'BEGIN {FS = ":.*## "} /^##@/ {printf "\n%s\n", substr($$0, 5)} /^[a-z0-9-]+:.*## / {printf "  make %-14s %s\n", $$1, $$2}' $(filter-out .env,$(MAKEFILE_LIST))

##@ Develop

dev: ## Run the engine from source, with reload. Builds and opens the helper only when ui = popup. Ctrl-C stops both
	@scripts/dev.sh

shell: ## Open a zsh (or SH=bash) that loads this tree's shell scripts, with no change to your dotfiles
	@scripts/shell.sh $(SH)

vm: ## Copy the tree to ~/figxit-dev on the VM (VM=omarchy) and run bun install there
	@scripts/vm.sh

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

smoke: ## Build the app, then test the bundle and the figxit command
	@SIGN_ID=- scripts/build.sh
	cd engine && bun run test/bundle.ts

stop: ## Stop the helper and the engine of dist/Figxit.app. The installed app keeps running
	@pkill -f "^$(CURDIR)/dist/Figxit.app/Contents/MacOS/figxit-(helper|engine)( |$$)"; true

clean: stop ## Remove the build output. Released versions in dist/Figxit-<version>/ stay
	rm -rf dist/Figxit.app dist/Figxit.dmg dist/dmg dist/feed dist/specs helper/.build

##@ Build

build: ## Build dist/Figxit.app. Signed with SIGN_ID from .env, or ad hoc
	@scripts/build.sh

dmg: build ## Build dist/Figxit.dmg with the drag-to-Applications window
	@scripts/dmg.sh

mac: build ## Build dist/mac-release: figxit-macos.tar.gz, which figxit update installs, and its SHA256SUMS line
	@scripts/mac.sh

linux: ## Build the Linux archives and SHA256SUMS in dist/linux-release, with Docker
	@scripts/linux.sh

-include internal/local.mk
