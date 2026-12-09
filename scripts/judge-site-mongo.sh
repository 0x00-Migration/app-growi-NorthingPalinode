#!/usr/bin/env bash
# Opt-in provisioning for an EMPTY, isolated single-user evaluator VM only.
# This script is not part of the app package and the app never invokes it.
set -euo pipefail
usage() { echo "Usage: bash scripts/judge-site-mongo.sh --isolated-guest /path/to/verified/mongod" >&2; exit 2; }
[[ $# == 2 && $1 == --isolated-guest && $EUID != 0 ]] || usage
src=$2
[[ -f $src ]] || { echo "Missing MongoDB 8.0.16 executable: $src" >&2; exit 1; }
[[ ${XDG_DATA_HOME:-$HOME/.local/share} == "$HOME/.local/share" &&
   ${XDG_STATE_HOME:-$HOME/.local/state} == "$HOME/.local/state" &&
   ${XDG_CONFIG_HOME:-$HOME/.config} == "$HOME/.config" ]] || { echo "This example targets the public guest's default XDG paths; adapt the unit for other paths." >&2; exit 1; }
sha=9d0df757157556b510342552c36c0ca470ee540b1b5eb1b37d938ebac15105b7
[[ $(sha256sum -- "$src" | cut -d' ' -f1) == "$sha" ]] || { echo 'Wrong binary: expected the documented 8.0.16 ubuntu2404 x86_64 mongod.' >&2; exit 1; }
unit=growi-judge-site-mongo.service
unit_src="$(cd "$(dirname "$0")" && pwd)/$unit"
unit_dst="$HOME/.config/systemd/user/$unit"
site="$HOME/.local/state/growi-judge-mongo"
app="$HOME/.local/share/acde/apps/growi"
sock="$app/mongodb-27017.sock"
systemctl --user show --property=Version --value >/dev/null || { echo 'Run from a terminal in the logged-in Dopame evaluation account.' >&2; exit 1; }
if [[ -e $unit_dst ]] && ! cmp -s "$unit_src" "$unit_dst"; then echo "Refusing to replace an existing different user unit: $unit_dst" >&2; exit 1; fi
if [[ -e $site && ! -f "$site/.judge-fixture-v1" ]]; then echo "Refusing to adopt a pre-existing database directory: $site" >&2; exit 1; fi
if ! systemctl --user is-active --quiet "$unit"; then
 if [[ -S $sock || -n $(ss -H -lnt 'sport = :27017') ]]; then echo "Socket/port already in use; ask the site's owner, do not remove it or start a second database." >&2; exit 1; fi
fi
umask 077
mkdir -p "$site/db" "$app" "$(dirname "$unit_dst")"
[[ -O $site && -O $app && -O $site/db && ! -L $site && ! -L $site/db && ! -L $app ]] || { echo 'Expected ordinary directories owned by the current Dopame user.' >&2; exit 1; }
touch "$site/.judge-fixture-v1"
if [[ ! -e "$site/mongod" ]]; then install -m 0700 "$src" "$site/mongod"; fi
[[ $(sha256sum -- "$site/mongod" | cut -d' ' -f1) == "$sha" ]] || { echo 'Unexpected existing site binary; not replacing it.' >&2; exit 1; }
"$site/mongod" --version | grep -F 'db version v8.0.16'
if [[ ! -e $unit_dst ]]; then install -m 0600 "$unit_src" "$unit_dst"; fi
systemctl --user daemon-reload
systemctl --user enable --now "$unit"
for ((i=0;i<30;i++)); do [[ -S $sock ]] && break; sleep 1; done
systemctl --user is-active --quiet "$unit" && [[ -S $sock && -O $sock && $(stat -c %a "$sock") == 700 ]] || { echo "No owned 0700 socket. Check: systemctl --user status $unit; journalctl --user -u $unit" >&2; exit 1; }
printf 'Site transport ready (%s); this is not yet proof of a writable primary. Initialize only a new empty set in GROWI.\n' "$sock"
