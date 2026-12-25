#!/bin/bash
# Checks every macOS app bundle a build produced (release/mac*/*.app):
# its signature is intact, Gatekeeper accepts it as a notarized
# Developer ID app, and the notarization ticket is stapled to it.
#
# When signing is expected (REQUIRE_SIGNED=true, or the Developer ID
# certificate secret is present) any failure exits non-zero, so a release
# that silently lost its signature or notarization cannot be published.
# Otherwise the script only reports, and self-signed builds still pass.
set -uo pipefail

cd "$(dirname "$0")/../release"

required=false
if [ "${REQUIRE_SIGNED:-}" = "true" ] || [ -n "${MAC_DEVELOPER_ID_P12:-}" ]; then
  required=true
fi

found=0
bad=0
for app in mac*/*.app; do
  [ -d "$app" ] || continue
  found=$((found + 1))
  ok=true

  if ! codesign --verify --deep --strict "$app" 2>/dev/null; then
    echo "FAIL $app: signature does not verify"
    ok=false
  fi

  assessment="$(spctl --assess --type execute -vv "$app" 2>&1 || true)"
  if ! printf '%s' "$assessment" | grep -q "source=Notarized Developer ID"; then
    echo "FAIL $app: Gatekeeper says: $(printf '%s' "$assessment" | tr '\n' ' ')"
    ok=false
  fi

  if ! xcrun stapler validate "$app" >/dev/null 2>&1; then
    echo "FAIL $app: no stapled notarization ticket"
    ok=false
  fi

  if $ok; then
    echo "ok   $app: $(printf '%s' "$assessment" | grep '^origin=' || true)"
  else
    bad=$((bad + 1))
  fi
done

if [ "$found" -eq 0 ]; then
  echo "verify-mac-signature: no app bundles found in release/" >&2
  exit 1
fi

if [ "$bad" -gt 0 ]; then
  if $required; then
    echo "verify-mac-signature: $bad of $found app(s) are not notarized Developer ID builds" >&2
    exit 1
  fi
  echo "verify-mac-signature: signing not expected for this build; reported only."
fi
