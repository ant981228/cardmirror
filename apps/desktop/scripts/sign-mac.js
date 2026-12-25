/**
 * electron-builder afterSign hook: re-sign the mac app with the stable
 * self-signed release cert ("CardMirror Local Signing", created by
 * scripts/setup-signing.sh).
 *
 * Why a hook: electron-builder only accepts Apple-issued identity types
 * (Developer ID / Apple Development / …) — a self-signed cert passed via
 * CSC_NAME is rejected with "falling back to ad-hoc signature". So we
 * let electron-builder do its ad-hoc pass (which lays down the right
 * per-binary entitlements), then re-sign everything with the stable
 * cert, preserving those entitlements and the hardened-runtime flags.
 *
 * Why sign at all: an ad-hoc signature changes the app's code identity
 * every build, so TCC grants (microphone) are wiped by every update.
 * The stable cert keeps the designated requirement constant, so grants
 * persist across auto-updates. (Gatekeeper first-install friction is
 * unchanged — only notarization removes that.)
 *
 * No-ops when the identity isn't in the keychain (contributor
 * machines) — those builds stay ad-hoc.
 *
 * Also no-ops when electron-builder already signed the app with an
 * Apple Developer ID certificate (release builds with the signing
 * secrets, see scripts/prepare-mac-signing.sh): that signature is the
 * notarized one and must be left as it is.
 */

'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');

const IDENTITY = process.env.CM_SIGN_IDENTITY || 'CardMirror Local Signing';

/** Whether the bundle already carries an Apple-issued Developer ID signature. */
function signedWithDeveloperId(appPath) {
  try {
    // codesign prints the signing chain to stderr.
    const result = spawnSync('codesign', ['-dvv', appPath], { encoding: 'utf8' });
    return /^Authority=Developer ID Application:/m.test(result.stderr || '');
  } catch {
    return false;
  }
}

exports.default = async function signMac(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
  );
  // electron-builder notarizes inside its own signing pass, before this
  // hook runs. Re-signing a Developer ID build here would replace that
  // signature and invalidate the notarization, so leave it alone.
  if (signedWithDeveloperId(appPath)) {
    console.log('  • sign-mac: Developer ID signature present; keeping it');
    return;
  }

  try {
    const identities = execFileSync('security', ['find-identity', '-p', 'codesigning'], {
      encoding: 'utf8',
    });
    if (!identities.includes(IDENTITY)) {
      console.log(`  • sign-mac: identity "${IDENTITY}" not installed; keeping ad-hoc signature`);
      return;
    }
  } catch {
    return;
  }

  console.log(`  • sign-mac: re-signing with "${IDENTITY}" file=${appPath}`);
  // --deep re-signs nested helpers/frameworks; --preserve-metadata keeps
  // the entitlements and hardened-runtime flags electron-builder's pass
  // already applied per binary.
  execFileSync(
    'codesign',
    [
      '--force',
      '--deep',
      '--preserve-metadata=entitlements,flags',
      '--sign',
      IDENTITY,
      appPath,
    ],
    { stdio: 'inherit' },
  );
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  console.log('  • sign-mac: signature verified');
};
