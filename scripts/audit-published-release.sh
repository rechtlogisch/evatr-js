#!/usr/bin/env bash
# Audit the latest published evatr-api release the way consumers install it.
#
# Scenarios:
#   highest  – install evatr-api@<latest> with production deps (npm's default:
#              highest versions satisfying each range), then npm audit --omit=dev
#   lowest   – pin each *direct* production dependency of the published package
#              to the lowest version that still satisfies its declared range
#              (via package.json overrides), then audit. This is the closest
#              practical npm equivalent of Composer's --prefer-lowest for the
#              package's own dependency ranges.
#   lockfile – optionally audit package-lock.json at the matching git tag with
#              --omit=dev (maintainer lockfile, not what npm consumers install)
#
# Limits of "lowest":
#   - npm has no --prefer-lowest. pnpm's resolution-mode=lowest-direct only
#     affects *direct* deps of the installing project; for a temp consumer that
#     depends on evatr-api, axios is transitive and would still resolve high.
#   - This script therefore forces lowest only for direct production deps of
#     the published package (currently axios). Transitive deps of those packages
#     still resolve to the highest versions that satisfy *their* ranges.
#   - It does not recursively prefer-lowest the entire tree.
#
# Usage:
#   scripts/audit-published-release.sh              # all scenarios
#   scripts/audit-published-release.sh highest
#   scripts/audit-published-release.sh lowest
#   scripts/audit-published-release.sh lockfile
#
set -euo pipefail

PACKAGE_NAME="${PACKAGE_NAME:-evatr-api}"
SCENARIO="${1:-all}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKDIR="${AUDIT_WORKDIR:-$(mktemp -d "${TMPDIR:-/tmp}/evatr-audit.XXXXXX")}"
KEEP_WORKDIR="${KEEP_WORKDIR:-0}"

cleanup() {
  if [[ "$KEEP_WORKDIR" != "1" && -d "$WORKDIR" ]]; then
    rm -rf "$WORKDIR"
  fi
}
trap cleanup EXIT

log() { printf '%s\n' "$*"; }
header() {
  log ""
  log "==============================================================================="
  log "$*"
  log "==============================================================================="
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "error: required command not found: $1" >&2
    exit 1
  }
}

require_cmd npm
require_cmd node
require_cmd jq

VERSION="$(npm view "$PACKAGE_NAME" version)"
TAG="v${VERSION}"

# Do not swallow lookup failures: treating them as "{}" would skip lowest pins
# and let a vulnerable range floor go unaudited.
DEPS_JSON=""
if ! DEPS_JSON="$(npm view "${PACKAGE_NAME}@${VERSION}" dependencies --json)"; then
  echo "error: failed to read production dependencies for ${PACKAGE_NAME}@${VERSION}" >&2
  exit 1
fi
if [[ -z "$DEPS_JSON" || "$DEPS_JSON" == "null" ]]; then
  # Successful lookup with no declared production dependencies.
  DEPS_JSON='{}'
fi
if ! echo "$DEPS_JSON" | jq -e 'type == "object"' >/dev/null; then
  echo "error: unexpected dependencies payload for ${PACKAGE_NAME}@${VERSION}: $DEPS_JSON" >&2
  exit 1
fi

header "Published package: ${PACKAGE_NAME}@${VERSION}"
log "Declared production dependencies:"
echo "$DEPS_JSON" | jq -r 'to_entries[]? | "  - \(.key): \(.value)"' || log "  (none)"
log "Workdir: $WORKDIR"

# Lowest version on the registry that satisfies a semver range (npm view lists
# matching versions ascending). Lookup failures and empty matches are errors:
# falling back to the original range would let npm install the highest version.
lowest_satisfying() {
  local name="$1"
  local range="$2"
  local matching
  if ! matching="$(npm view "${name}@${range}" version --json)"; then
    echo "error: failed to list versions for ${name}@${range}" >&2
    return 1
  fi
  if [[ -z "$matching" || "$matching" == "null" ]]; then
    echo "error: no published versions of ${name} match ${range}" >&2
    return 1
  fi
  if echo "$matching" | jq -e 'type == "array"' >/dev/null 2>&1; then
    local low
    low="$(echo "$matching" | jq -r '.[0]')"
    if [[ -z "$low" || "$low" == "null" ]]; then
      echo "error: empty version list for ${name}@${range}" >&2
      return 1
    fi
    printf '%s\n' "$low"
    return 0
  fi
  echo "$matching" | jq -r '.'
}

build_lowest_overrides() {
  local overrides='{}'
  local name range low
  while IFS=$'\t' read -r name range; do
    [[ -z "$name" ]] && continue
    if ! low="$(lowest_satisfying "$name" "$range")"; then
      return 1
    fi
    # Diagnostics on stderr so stdout stays pure JSON.
    printf '  lowest for %s@%s -> %s\n' "$name" "$range" "$low" >&2
    overrides="$(jq -c --arg n "$name" --arg v "$low" '. + {($n): $v}' <<<"$overrides")"
  done < <(echo "$DEPS_JSON" | jq -r 'to_entries[]? | "\(.key)\t\(.value)"')
  printf '%s\n' "$overrides"
}

run_audit_in_dir() {
  local label="$1"
  local dir="$2"
  (
    cd "$dir"
    if [[ ! -f package-lock.json ]]; then
      echo "error: [$label] package-lock.json missing; refusing to audit an empty tree" >&2
      return 1
    fi
    log ""
    log "[$label] installed production tree:"
    npm ls --omit=dev --all || true
    log ""
    log "[$label] running: npm audit --omit=dev"
    if npm audit --omit=dev; then
      log "[$label] RESULT: clean (0 production vulnerabilities)"
      return 0
    else
      local code=$?
      log "[$label] RESULT: FAILED (production vulnerabilities found, exit $code)"
      return "$code"
    fi
  )
}

scenario_highest() {
  header "Scenario: HIGHEST (npm default resolution for ${PACKAGE_NAME}@${VERSION})"
  local dir="$WORKDIR/highest"
  mkdir -p "$dir"
  cat >"$dir/package.json" <<EOF
{
  "name": "evatr-published-audit-highest",
  "private": true,
  "dependencies": {
    "$PACKAGE_NAME": "$VERSION"
  }
}
EOF
  (
    cd "$dir"
    npm install --omit=dev --no-fund --no-audit
  )
  run_audit_in_dir "highest" "$dir"
}

scenario_lowest() {
  header "Scenario: LOWEST (direct production deps pinned to range minimums)"
  log "Building overrides from published dependency ranges..."
  local overrides
  if ! overrides="$(build_lowest_overrides)"; then
    log "[lowest] RESULT: FAILED (could not pin lowest direct production versions)"
    return 1
  fi
  log "overrides: $overrides"

  local dir="$WORKDIR/lowest"
  mkdir -p "$dir"
  jq -n \
    --arg pkg "$PACKAGE_NAME" \
    --arg ver "$VERSION" \
    --argjson overrides "$overrides" \
    '{
      name: "evatr-published-audit-lowest",
      private: true,
      dependencies: {($pkg): $ver},
      overrides: $overrides
    }' >"$dir/package.json"

  (
    cd "$dir"
    npm install --omit=dev --no-fund --no-audit
  )
  run_audit_in_dir "lowest" "$dir"
}

scenario_lockfile() {
  header "Scenario: TAG LOCKFILE (${TAG} package-lock.json, production only)"
  local dir="$WORKDIR/lockfile"
  mkdir -p "$dir"

  if [[ ! -d "${ROOT_DIR}/.git" ]]; then
    log "[lockfile] RESULT: SKIPPED (no git checkout available to read ${TAG})"
    return 0
  fi

  if ! git -C "$ROOT_DIR" rev-parse "$TAG" >/dev/null 2>&1; then
    log "Fetching tag ${TAG} from origin..."
    if ! git -C "$ROOT_DIR" fetch --depth 1 origin "refs/tags/${TAG}:refs/tags/${TAG}" >/dev/null 2>&1; then
      log "[lockfile] RESULT: SKIPPED (tag ${TAG} not available locally or on origin)"
      return 0
    fi
  fi

  if ! git -C "$ROOT_DIR" cat-file -e "${TAG}:package-lock.json" 2>/dev/null; then
    log "[lockfile] RESULT: SKIPPED (no package-lock.json at ${TAG})"
    return 0
  fi

  git -C "$ROOT_DIR" archive "$TAG" package.json package-lock.json | tar -x -C "$dir"

  (
    cd "$dir"
    npm ci --omit=dev --no-fund --no-audit
  )
  run_audit_in_dir "lockfile" "$dir"
}

FAILED=0
FAILED_SCENARIOS=()

run_scenario() {
  local name="$1"
  local fn="$2"
  # Keep errexit inside the scenario so a failed install/lookup cannot be
  # overwritten by a later successful audit. Capture status in the parent so
  # remaining scenarios still run.
  set +e
  (
    set -euo pipefail
    "$fn"
  )
  local code=$?
  set -e
  if [[ $code -ne 0 ]]; then
    FAILED=1
    FAILED_SCENARIOS+=("$name")
  fi
}

case "$SCENARIO" in
  all)
    run_scenario highest scenario_highest
    run_scenario lowest scenario_lowest
    run_scenario lockfile scenario_lockfile
    ;;
  highest) run_scenario highest scenario_highest ;;
  lowest) run_scenario lowest scenario_lowest ;;
  lockfile) run_scenario lockfile scenario_lockfile ;;
  *)
    echo "usage: $0 [all|highest|lowest|lockfile]" >&2
    exit 2
    ;;
esac

header "Summary for ${PACKAGE_NAME}@${VERSION}"
if [[ $FAILED -eq 0 ]]; then
  log "All requested scenarios passed (no production vulnerabilities)."
  exit 0
fi

log "FAILED scenarios: ${FAILED_SCENARIOS[*]}"
log "A scenario failed (production vulnerabilities or setup/lookup error)."
exit 1
