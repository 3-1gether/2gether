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

# ---------------------------------------------------------------- lint / fmt

.PHONY: fmt
fmt: ## Verify formatting without modifying files.
	$(CARGO) fmt --all -- --check

.PHONY: fmt-fix
fmt-fix: ## Format the code in place.
	$(CARGO) fmt --all

.PHONY: clippy
clippy: ## Run clippy, denying warnings.
	$(CARGO) clippy --all-targets -- -D warnings

.PHONY: clippy-fix
clippy-fix: ## Apply clippy's suggestions, then deny what is left.
	$(CARGO) clippy --all-targets --fix --allow-dirty -- -D warnings

# ---------------------------------------------------------------- coverage

# cargo resolves `cargo-llvm-cov` from $CARGO_HOME/bin too, so ask cargo rather than the PATH.
.PHONY: coverage-tool
coverage-tool:
	@$(CARGO) llvm-cov --version >/dev/null 2>&1 || \
		{ echo "cargo-llvm-cov not found. Run 'make setup-coverage' first."; exit 1; }

.PHONY: coverage
coverage: coverage-tool ## Print a test coverage summary (requires cargo-llvm-cov).
	$(CARGO) llvm-cov --summary-only

.PHONY: coverage-html
coverage-html: coverage-tool ## Generate an HTML coverage report (target/coverage/html).
	$(CARGO) llvm-cov --html --output-dir $(COVERAGE_DIR)
	@echo "    report: $(COVERAGE_DIR)/html/index.html"

.PHONY: coverage-check
coverage-check: coverage-tool ## Fail if line coverage is below COVERAGE_MIN (default 80%).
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
doc: ## Build rustdoc (no dependencies).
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
check: fmt clippy check-unused-deps check-outdated sort-toml update-dry-run ## fmt, clippy, unused/outdated deps, sorted Cargo.toml, pending updates.

.PHONY: ci
ci: fmt clippy check-unused-deps sort-toml audit ## fmt, clippy, unused deps, sorted Cargo.toml, security audit.

.PHONY: fix
fix: fmt-fix clippy-fix update check-unused-deps check-outdated sort-toml-fix ## Format, apply clippy fixes, update Cargo.lock, sort Cargo.toml.

# ---------------------------------------------------------------- clean

.PHONY: clean
clean: ## Remove the target directory.
	$(CARGO) clean
