#!/usr/bin/env bash
# FinalProxyCenter insights companion: install, update or roll back on a systemd Linux host
# (Debian/Ubuntu LXC container or VM, x86_64 or aarch64). Run as root. Safe to re-run.
#
#   install.sh                        install, or update to the latest release
#   install.sh --version v1.2.3       install or update to that release
#   install.sh --file <package.tgz>   install a local package (checked against SHA256SUMS beside it)
#   install.sh --rollback             switch back to the previously installed release
#
# Options: --repo owner/name (GitHub repository with the releases; remembered for later updates),
#          --force (reinstall the same version).
# After the first install the script is available as `finalproxycenter-update`.
#
# Layout:
#   /opt/finalproxycenter/releases/<version>   unpacked releases (the newest few are kept)
#   /opt/finalproxycenter/current              symlink to the active release
#   /etc/finalproxycenter/insights.env         settings, mode 0600 (never overwritten)
#   /var/lib/finalproxycenter                  database (systemd StateDirectory)
# An update switches `current` only after the new binary runs here, restarts the service and
# waits for it to report the new version as healthy; otherwise it switches back.
set -euo pipefail

DEFAULT_REPO="FinalFactory/FinalProxyCenter"   # public GitHub mirror with the releases
PREFIX=/opt/finalproxycenter
ETC=/etc/finalproxycenter
ENV_FILE=$ETC/insights.env
REPO_FILE=$ETC/release-repo
UNIT=finalproxycenter-insights
UNIT_FILE=/etc/systemd/system/$UNIT.service
UPDATE_LINK=/usr/local/sbin/finalproxycenter-update
KEEP_RELEASES=3
HEALTH_TIMEOUT=30

log() { printf '[finalproxycenter] %s\n' "$*"; }
die() { printf '[finalproxycenter] error: %s\n' "$*" >&2; exit 1; }

usage() { sed -n '2,13s/^# \{0,1\}//p' "$0" 2>/dev/null || true; exit "${1:-0}"; }

ACTION=install
REQUESTED=""
FILE=""
REPO=""
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --version|--file|--repo) if [ $# -lt 2 ] || [ -z "$2" ]; then die "$1 needs a value"; fi ;;
  esac
  case "$1" in
    --version) REQUESTED="$2"; shift 2 ;;
    --file) FILE="$2"; shift 2 ;;
    --repo) REPO="$2"; shift 2 ;;
    --rollback) ACTION=rollback; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; usage 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (for example with sudo)"
for tool in curl tar sha256sum systemctl flock install; do
  command -v "$tool" >/dev/null 2>&1 || die "missing required tool: $tool"
done
[ -d /run/systemd/system ] || die "systemd is not running here; this installer needs a systemd host"

mkdir -p "$PREFIX/releases"
exec 9>"$PREFIX/.install.lock"
flock -n 9 || die "another install or update is running"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

normalize_version() {
  local version="${1#v}"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || return 1
  printf '%s' "$version"
}

current_version() {
  [ -L "$PREFIX/current" ] || return 0
  basename "$(readlink "$PREFIX/current")"
}

previous_version() { if [ -f "$PREFIX/.previous" ]; then cat "$PREFIX/.previous"; fi; }

host_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo x64 ;;
    aarch64|arm64) echo arm64 ;;
    *) die "unsupported CPU architecture $(uname -m) (supported: x86_64, aarch64)" ;;
  esac
}

check_libc() {
  if command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; then
    die "musl-based systems (Alpine) are not supported; use a Debian or Ubuntu container"
  fi
}

resolve_repo() {
  [ -n "$REPO" ] || REPO="${FPC_REPO:-}"
  [ -n "$REPO" ] || { [ -f "$REPO_FILE" ] && REPO=$(cat "$REPO_FILE"); } || true
  [ -n "$REPO" ] || REPO="$DEFAULT_REPO"
  [ -n "$REPO" ] || die "no release source: pass --repo owner/name (GitHub) or --file <package>"
  [[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "--repo must look like owner/name"
}

latest_version() {
  local url
  url=$(curl -fsSLI --retry 3 -o /dev/null -w '%{url_effective}' \
    "https://github.com/$REPO/releases/latest") || die "cannot reach GitHub releases of $REPO"
  normalize_version "${url##*/}" || die "$REPO has no published release yet"
}

# Verifies $1 against the SHA256SUMS file $2.
verify_checksum() {
  local file="$1" sums="$2" name expected
  name=$(basename "$file")
  expected=$(awk -v name="$name" '$2 == name || $2 == "*" name { print $1 }' "$sums")
  [ -n "$expected" ] || die "SHA256SUMS has no entry for $name"
  printf '%s  %s\n' "$expected" "$file" | sha256sum -c --quiet - >/dev/null 2>&1 \
    || die "checksum mismatch for $name; the download is corrupt or was tampered with"
  log "checksum ok ($name)"
}

download_package() {
  local version="$1" arch name base
  arch=$(host_arch)
  name="finalproxycenter-$version-linux-$arch.tar.gz"
  base="https://github.com/$REPO/releases/download/v$version"
  log "downloading $name from $REPO"
  curl -fsSL --retry 3 -o "$TMP/$name" "$base/$name" || die "download failed: $base/$name"
  curl -fsSL --retry 3 -o "$TMP/SHA256SUMS" "$base/SHA256SUMS" || die "download failed: SHA256SUMS"
  verify_checksum "$TMP/$name" "$TMP/SHA256SUMS"
  PACKAGE="$TMP/$name"
}

# Unpacks $PACKAGE into a staging directory and sets PACKAGE_DIR and PACKAGE_VERSION.
unpack_package() {
  local stage="$TMP/unpack" dirs
  mkdir -p "$stage"
  tar -xzf "$PACKAGE" -C "$stage" --no-same-owner --no-same-permissions \
    || die "cannot unpack $(basename "$PACKAGE")"
  dirs=$(find "$stage" -mindepth 1 -maxdepth 1 -type d)
  [ "$(printf '%s\n' "$dirs" | wc -l)" -eq 1 ] || die "unexpected package layout"
  PACKAGE_DIR="$dirs"
  for required in VERSION finalproxycenter-insights public/index.html install.sh \
    finalproxycenter-insights.service insights.env.example; do
    [ -f "$PACKAGE_DIR/$required" ] || die "package is missing $required"
  done
  PACKAGE_VERSION=$(normalize_version "$(tr -d '[:space:]' < "$PACKAGE_DIR/VERSION")") \
    || die "package has an invalid VERSION"
}

# Moves the unpacked package into releases/ after proving the binary runs on this host.
stage_release() {
  local version="$1" target="$PREFIX/releases/$1" reported
  rm -rf "$target.new"
  cp -R "$PACKAGE_DIR" "$target.new"
  chmod -R u=rwX,go=rX "$target.new"
  chmod 0755 "$target.new/finalproxycenter-insights" "$target.new/install.sh"
  # Run from /opt, not the temp dir: /tmp may be mounted noexec.
  if ! reported=$("$target.new/finalproxycenter-insights" --version 2>&1); then
    rm -rf "$target.new"
    die "the companion binary does not run on this host: $reported"
  fi
  if [ "$reported" != "$version" ]; then
    rm -rf "$target.new"
    die "package binary reports version $reported, expected $version"
  fi
  rm -rf "$target"
  mv "$target.new" "$target"
}

switch_to() {
  ln -sfn "releases/$1" "$PREFIX/current.new"
  mv -Tf "$PREFIX/current.new" "$PREFIX/current"
}

install_host_files() {
  install -m 0644 "$PREFIX/current/finalproxycenter-insights.service" "$UNIT_FILE"
  systemctl daemon-reload
  install -d -m 0755 "$ETC" "$(dirname "$UPDATE_LINK")"
  ln -sfn "$PREFIX/current/install.sh" "$UPDATE_LINK"
  if [ ! -f "$ENV_FILE" ]; then
    install -m 0600 "$PREFIX/current/insights.env.example" "$ENV_FILE"
    log "created $ENV_FILE from the template"
  fi
  if [ -n "$REPO" ]; then printf '%s\n' "$REPO" > "$REPO_FILE"; fi
}

# Last assignment of $1 in the settings file, without surrounding quotes. Never sources the file.
env_value() {
  sed -n "s/^[[:space:]]*$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
}

health_url() {
  local host port
  host=$(env_value HOST)
  port=$(env_value PORT)
  case "$host" in
    ''|0.0.0.0|::) host=127.0.0.1 ;;
    *:*) host="[$host]" ;;
  esac
  printf 'http://%s:%s/insights/api/health' "$host" "${port:-8318}"
}

wait_healthy() {
  local expected="$1" url body
  url=$(health_url)
  for _ in $(seq 1 "$HEALTH_TIMEOUT"); do
    if body=$(curl -fsS --max-time 2 "$url" 2>/dev/null); then
      case "$body" in *"\"version\":\"$expected\""*) return 0 ;; esac
    fi
    sleep 1
  done
  return 1
}

restart_and_check() {
  local version="$1" previous="$2"
  systemctl enable "$UNIT" >/dev/null 2>&1
  if systemctl restart "$UNIT" && wait_healthy "$version"; then
    log "running $version on $(health_url | sed 's#/insights/api/health##')"
    return 0
  fi
  log "$version did not become healthy within ${HEALTH_TIMEOUT}s; recent log:"
  journalctl -u "$UNIT" -n 20 --no-pager 2>/dev/null || true
  if [ -n "$previous" ] && [ -d "$PREFIX/releases/$previous" ]; then
    log "switching back to $previous"
    switch_to "$previous"
    install_host_files
    systemctl restart "$UNIT" || true
    if wait_healthy "$previous"; then log "rolled back to $previous"; else log "$previous is not healthy either"; fi
  fi
  return 1
}

start_service() {
  local version="$1" previous="$2" changed="$3"
  if ! grep -Eq '^[[:space:]]*CPA_MANAGEMENT_KEY=["'\'']?[^[:space:]"'\'']' "$ENV_FILE"; then
    systemctl enable "$UNIT" >/dev/null 2>&1
    log "installed $version. Next: set CPA_MANAGEMENT_KEY (and HOST/ALLOW_REMOTE for LAN access)"
    log "in $ENV_FILE, then run: systemctl start $UNIT"
    return 0
  fi
  if [ "$changed" = 0 ] && systemctl is-active --quiet "$UNIT"; then
    wait_healthy "$version" && log "$version is running and healthy" && return 0
  fi
  restart_and_check "$version" "$previous"
}

prune_releases() {
  local current previous
  current=$(current_version)
  previous=$(previous_version)
  # Newest first; keep the active and the rollback release regardless of age.
  find "$PREFIX/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %f\n' | sort -rn \
    | awk '{ print $2 }' | tail -n +$((KEEP_RELEASES + 1)) | while read -r old; do
      [ "$old" = "$current" ] || [ "$old" = "$previous" ] || rm -rf "${PREFIX:?}/releases/$old"
    done
}

do_install() {
  local current target changed=0 old_previous=""
  check_libc
  current=$(current_version)
  if [ -n "$FILE" ]; then
    [ -f "$FILE" ] || die "no such file: $FILE"
    PACKAGE=$(readlink -f "$FILE")
    if [ -f "$(dirname "$PACKAGE")/SHA256SUMS" ]; then
      verify_checksum "$PACKAGE" "$(dirname "$PACKAGE")/SHA256SUMS"
    else
      log "warning: no SHA256SUMS beside the package; skipping the checksum check"
    fi
    unpack_package
    target="$PACKAGE_VERSION"
  else
    resolve_repo
    if [ -n "$REQUESTED" ]; then
      target=$(normalize_version "$REQUESTED") || die "--version must look like v1.2.3"
    else
      target=$(latest_version)
    fi
  fi

  if [ "$target" = "$current" ] && [ "$FORCE" = 0 ]; then
    log "already on $target"
  else
    if [ -z "$FILE" ]; then
      download_package "$target"
      unpack_package
      [ "$PACKAGE_VERSION" = "$target" ] || die "package contains $PACKAGE_VERSION, expected $target"
    fi
    stage_release "$target"
    old_previous=$(previous_version)
    if [ -n "$current" ] && [ "$current" != "$target" ]; then printf '%s\n' "$current" > "$PREFIX/.previous"; fi
    switch_to "$target"
    changed=1
    if [ -n "$current" ]; then log "updated $current -> $target"; else log "installed $target"; fi
  fi
  install_host_files
  local rollback_to=""
  if [ "$changed" = 1 ] && [ "$current" != "$target" ]; then rollback_to="$current"; fi
  if ! start_service "$target" "$rollback_to" "$changed"; then
    # restart_and_check switched back to $current; restore the rollback history and drop the
    # release that failed so `--rollback` never lands on it.
    if [ -n "$rollback_to" ] && [ "$(current_version)" = "$rollback_to" ]; then
      if [ -n "$old_previous" ]; then printf '%s\n' "$old_previous" > "$PREFIX/.previous"; else rm -f "$PREFIX/.previous"; fi
      rm -rf "${PREFIX:?}/releases/$target"
    fi
    exit 1
  fi
  prune_releases
}

do_rollback() {
  local current previous
  current=$(current_version)
  previous=$(previous_version)
  if [ -z "$previous" ] || [ ! -d "$PREFIX/releases/$previous" ]; then
    die "no previous release to roll back to"
  fi
  [ "$previous" != "$current" ] || die "already on $previous"
  switch_to "$previous"
  printf '%s\n' "$current" > "$PREFIX/.previous"
  log "switched $current -> $previous"
  install_host_files
  start_service "$previous" "$current" 1
}

case "$ACTION" in
  install) do_install ;;
  rollback) do_rollback ;;
esac
