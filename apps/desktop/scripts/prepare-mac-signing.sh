#!/bin/bash
# CI step: switch a macOS build to Apple Developer ID signing and
# notarization when the release credentials are available.
#
# Reads these from the environment (workflow secrets):
#   MAC_DEVELOPER_ID_P12           base64 of the Developer ID certificate + key
#   MAC_DEVELOPER_ID_P12_PASSWORD  its password
#   APPLE_API_KEY_P8               App Store Connect API key (notarization)
#   APPLE_API_KEY_ID, APPLE_API_ISSUER
#
# The certificate goes into a keychain made for this build, which is put
# on the keychain search list so electron-builder finds the Developer ID
# identity there by itself; CSC_KEYCHAIN points it at that keychain.
# (electron-builder can also import a certificate given as CSC_LINK, but
# its import hands the certificate's password to `security
# set-key-partition-list` where the keychain's password belongs, and
# current macOS runners reject that.)
#
# APPLE_API_KEY / APPLE_API_KEY_ID / APPLE_API_ISSUER, exported for the
# later build steps, make electron-builder submit the signed app to
# Apple and staple the ticket.
#
# Without the certificate secret this does nothing, so fork and
# contributor builds keep the self-signed identity (see sign-mac.js).
set -euo pipefail

if [ -z "${MAC_DEVELOPER_ID_P12:-}" ]; then
  echo "MAC_DEVELOPER_ID_P12 not set: keeping the self-signed identity."
  exit 0
fi

KEYCHAIN="$RUNNER_TEMP/cardmirror-developer-id.keychain-db"
KEYCHAIN_PASSWORD="$(openssl rand -hex 24)"
security create-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"
security set-keychain-settings -lut 21600 "$KEYCHAIN"
security unlock-keychain -p "$KEYCHAIN_PASSWORD" "$KEYCHAIN"

P12="$RUNNER_TEMP/developer-id.p12"
(umask 077 && printf '%s' "$MAC_DEVELOPER_ID_P12" | base64 -d > "$P12")
security import "$P12" -k "$KEYCHAIN" -f pkcs12 -P "$MAC_DEVELOPER_ID_P12_PASSWORD" \
  -T /usr/bin/codesign -T /usr/bin/productbuild
rm -f "$P12"

# Let codesign use the key without a prompt, and make the keychain
# visible to identity lookups alongside the ones already searched.
security set-key-partition-list -S apple-tool:,apple: -s -k "$KEYCHAIN_PASSWORD" "$KEYCHAIN" >/dev/null
EXISTING=()
while IFS= read -r line; do
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line#\"}"
  line="${line%\"}"
  [ -n "$line" ] && EXISTING+=("$line")
done < <(security list-keychains -d user)
security list-keychains -d user -s "$KEYCHAIN" "${EXISTING[@]}"

if ! security find-identity -v -p codesigning "$KEYCHAIN" | grep -q "Developer ID Application"; then
  echo "No valid Developer ID Application identity after import." >&2
  exit 1
fi

echo "CSC_KEYCHAIN=$KEYCHAIN" >> "$GITHUB_ENV"
echo "Developer ID signing enabled."

if [ -z "${APPLE_API_KEY_P8:-}" ]; then
  echo "APPLE_API_KEY_P8 not set: the build will be signed but not notarized."
  exit 0
fi

KEY_FILE="$RUNNER_TEMP/AuthKey_${APPLE_API_KEY_ID}.p8"
(umask 077 && printf '%s\n' "$APPLE_API_KEY_P8" > "$KEY_FILE")
{
  echo "APPLE_API_KEY=$KEY_FILE"
  echo "APPLE_API_KEY_ID=$APPLE_API_KEY_ID"
  echo "APPLE_API_ISSUER=$APPLE_API_ISSUER"
} >> "$GITHUB_ENV"
echo "Notarization enabled."
