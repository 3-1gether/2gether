# 2gether — common Rust dev commands.
#
# Usage: `make <target>`. Run `make help` for the full list.

CARGO ?= cargo

# Coverage settings (used by the coverage-* targets, all overridable).
COVERAGE_DIR ?= target/coverage
COVERAGE_MIN ?= 80

# Advisory IDs that `make audit` should ignore, comma- and/or space-separated, e.g.
#   make audit AUDIT_IGNORE=RUSTSEC-2023-0071
AUDIT_IGNORE ?=

COMMA := ,
AUDIT_IGNORE_IDS   := $(strip $(subst $(COMMA), ,$(AUDIT_IGNORE)))
AUDIT_IGNORE_FLAGS := $(foreach id,$(AUDIT_IGNORE_IDS),--ignore $(id))

.DEFAULT_GOAL := help

.PHONY: help
help: ## Show this help.
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z0-9_-]+:.*?## / {printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

# ---------------------------------------------------------------- server

BIN = $(or $(CARGO_TARGET_DIR),target)/release/twogether

# The compiler and the checks for the pages (ts/), as package-lock.json pins them. Every build of the
# server compiles the pages (build.rs).
node_modules: package-lock.json
	npm ci --ignore-scripts
	@touch $@

.PHONY: run
run: node_modules ## Run the server on http://localhost:8443, with the pages straight from web/.
	$(CARGO) run --release -- -insecure -static web

.PHONY: pages
pages: node_modules ## Compile only the pages' scripts (ts/ into web/), for a server that runs with -static web.
	node_modules/.bin/tsc -p ts
	node_modules/.bin/tsc -p ts/admin

.PHONY: build
build: node_modules ## Build the server (target/release/twogether).
	$(CARGO) build --release --locked

.PHONY: test
test: node_modules ## Run the server's tests.
	$(CARGO) test --locked

# ---------------------------------------------------------------- lint / fmt

.PHONY: fmt
fmt: ## Verify formatting without modifying files.
	$(CARGO) fmt --all -- --check

.PHONY: fmt-fix
fmt-fix: ## Format the code in place.
	$(CARGO) fmt --all

.PHONY: clippy
clippy: node_modules ## Run clippy, denying warnings.
	$(CARGO) clippy --all-targets -- -D warnings

.PHONY: clippy-fix
clippy-fix: node_modules ## Apply clippy's suggestions, then deny what is left.
	$(CARGO) clippy --all-targets --fix --allow-dirty -- -D warnings

.PHONY: types
types: node_modules ## Check the pages' types (ts/), and that nothing gets around them (no `any`, no casts).
	node_modules/.bin/tsc -p ts --noEmit
	node_modules/.bin/tsc -p ts/admin --noEmit
	node_modules/.bin/eslint --max-warnings 0 ts

# ---------------------------------------------------------------- browser tests

SUITES := e2e-calls e2e-contacts e2e-office e2e-protocol
e2e-calls: E2E = 8530 calls-e2e.mjs
e2e-contacts: E2E = 8531 calls-contacts-e2e.mjs
e2e-office: E2E = 8532 backoffice-e2e.mjs
e2e-protocol: E2E = 8533 protocol-e2e.mjs

.PHONY: e2e
e2e: ## Run the four browser test suites at once (muted; needs Node 22 and Chromium).
	@$(MAKE) --no-print-directory -k -j$(words $(SUITES)) $(SUITES)

# Each suite has its own server and data. Its log and screenshots stay in target/e2e/<suite>/.
.PHONY: $(SUITES)
$(SUITES): e2e-%: build
	@d=target/e2e/$*; url=http://127.0.0.1:$(word 1,$(E2E)); \
	rm -rf $$d; mkdir -p $$d/data $$d/groups $$d/shots; \
	echo '{"writableGroups": true, "users": {"admin": {"password": "adminpw", "permissions": "admin"}}}' > $$d/data/config.json; \
	TWOGETHER_RING_TIMEOUT_SECS=8 $(BIN) -insecure -http $${url#http://} -static web -data $$d/data -groups $$d/groups -turn "" > $$d/server.log 2>&1 & \
	server=$$!; trap 'kill $$server 2>/dev/null' EXIT; sleep 1; \
	kill -0 $$server 2>/dev/null || { echo "$*: the server didn't start"; cat $$d/server.log; exit 1; }; \
	BASE_URL=$$url DATA_DIR=$$d/data GROUPS_DIR=$$d/groups SCREENSHOTS=$$d/shots timeout 420 node tests/$(word 2,$(E2E)) > $$d/log 2>&1; result=$$?; \
	grep -E '^FAIL|passed' $$d/log | sed 's/^/$*: /'; \
	[ $$result = 0 ] || echo "$*: failed, see $$d/log"; exit $$result

# ---------------------------------------------------------------- builds

PI := aarch64-unknown-linux-gnu

.PHONY: pi
pi: export CARGO_TARGET_DIR = $(CURDIR)/target/pi
pi: export CARGO_BUILD_BUILD_DIR = $(CURDIR)/target/pi/build
pi: export CC_aarch64_unknown_linux_gnu = $(CURDIR)/deploy/zcc-pi
pi: export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER = $(CURDIR)/deploy/zcc-pi
pi: node_modules ## Build the server for a Raspberry Pi (needs zig and `rustup target add aarch64-unknown-linux-gnu`).
	$(CARGO) build --release --locked --target $(PI)
	@sha256sum target/pi/$(PI)/release/twogether

.PHONY: android-test
android-test: ## Run the Android app's unit tests.
	cd android && ./gradlew testDebugUnitTest

.PHONY: e2e-android
e2e-android: build ## Use the Android app as a person does, with a caller in a browser (needs a running emulator, never a real phone).
	BIN=$(BIN) node tests/android-e2e.mjs android/gradlew -p android -q -Pcoverage createDebugAndroidTestCoverageReport
	@echo "Lines covered: android/app/build/reports/coverage/androidTest/debug/connected/index.html"

.PHONY: bundle
bundle: ## Build the Android bundle for Google Play (needs the upload key, see android/README.md).
	cd android && ./gradlew bundlePlay
	@ls -l android/app/build/outputs/bundle/play/app-play.aab

# ---------------------------------------------------------------- coverage

# cargo resolves `cargo-llvm-cov` from $CARGO_HOME/bin too, so ask cargo rather than the PATH.
.PHONY: coverage-tool
coverage-tool:
	@$(CARGO) llvm-cov --version >/dev/null 2>&1 || \
		{ echo "cargo-llvm-cov not found. Run 'make setup-coverage' first."; exit 1; }

.PHONY: coverage
coverage: coverage-tool node_modules ## Print a test coverage summary (requires cargo-llvm-cov).
	$(CARGO) llvm-cov --summary-only

.PHONY: coverage-html
coverage-html: coverage-tool node_modules ## Generate an HTML coverage report (target/coverage/html).
	$(CARGO) llvm-cov --html --output-dir $(COVERAGE_DIR)
	@echo "    report: $(COVERAGE_DIR)/html/index.html"

.PHONY: coverage-check
coverage-check: coverage-tool node_modules ## Fail if line coverage is below COVERAGE_MIN (default 80%).
	$(CARGO) llvm-cov --summary-only --fail-under-lines $(COVERAGE_MIN)

.PHONY: coverage-clean
coverage-clean: ## Remove coverage profiling data and reports.
	rm -rf $(COVERAGE_DIR)
	-$(CARGO) llvm-cov clean

# ---------------------------------------------------------------- setup

.PHONY: setup-coverage
setup-coverage: ## Install llvm-tools-preview and cargo-llvm-cov.
	-rustup component add llvm-tools-preview
	MAKEFLAGS= $(CARGO) install cargo-llvm-cov --locked

.PHONY: setup-check
setup-check: ## Install the tools check needs (cargo-machete, -outdated, -sort, -audit).
	-rustup component add rustfmt clippy
	MAKEFLAGS= $(CARGO) install --locked cargo-machete cargo-outdated cargo-sort cargo-audit

# ---------------------------------------------------------------- docs

.PHONY: doc
doc: node_modules ## Build rustdoc (no dependencies).
	$(CARGO) doc --no-deps

# ---------------------------------------------------------------- dependencies

.PHONY: update-dry-run
update-dry-run: ## Show available updates without modifying Cargo.lock.
	$(CARGO) update --dry-run

.PHONY: update
update: ## Update dependencies in Cargo.lock.
	$(CARGO) update

.PHONY: check-unused-deps
check-unused-deps: ## Check for unused dependencies (requires cargo-machete).
	$(CARGO) machete

.PHONY: check-outdated
check-outdated: ## List outdated direct dependencies (requires cargo-outdated).
	$(CARGO) outdated -R

.PHONY: sort-toml
sort-toml: ## Verify Cargo.toml is sorted (requires cargo-sort).
	$(CARGO) sort -cg

.PHONY: sort-toml-fix
sort-toml-fix: ## Sort Cargo.toml in place (requires cargo-sort).
	$(CARGO) sort -g

.PHONY: audit
audit: ## Check dependencies for security advisories (skip some with AUDIT_IGNORE).
	$(CARGO) audit $(AUDIT_IGNORE_FLAGS)

# ---------------------------------------------------------------- bundles

.PHONY: check
check: fmt clippy types check-unused-deps check-outdated sort-toml update-dry-run ## fmt, clippy, the pages' types, unused/outdated deps, sorted Cargo.toml, pending updates.

.PHONY: ci
ci: fmt clippy types check-unused-deps sort-toml audit ## fmt, clippy, the pages' types, unused deps, sorted Cargo.toml, security audit.

.PHONY: fix
fix: fmt-fix clippy-fix update check-unused-deps check-outdated sort-toml-fix ## Format, apply clippy fixes, update Cargo.lock, sort Cargo.toml.

# ---------------------------------------------------------------- clean

.PHONY: clean
clean: ## Remove the target directory.
	$(CARGO) clean
