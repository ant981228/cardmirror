#!/usr/bin/env node
/**
 * Reports the Authenticode signature of every Windows executable a
 * build produced: the installers in `release/` and the app executables
 * in `release/win*-unpacked/`.
 *
 * When signing is expected, the script exits non-zero unless every one
 * of them is validly signed by the configured publisher. Signing is
 * expected when the Azure client id is present or REQUIRE_SIGNED is
 * "true". Without either it only reports, so unsigned fork and
 * contributor builds still pass.
 *
 * Why a hard failure: once a signed build is installed, electron-updater
 * accepts only updates signed by the same publisher. A release that
 * silently came out unsigned could never be installed by those users.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { SIGNING } = require('./win-sign-args.cjs');

const RELEASE_DIR = path.join(__dirname, '..', 'release');

/** Top-level `.exe` files of a directory, or none when it is missing. */
function exesIn(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith('.exe'))
    .map((name) => path.join(dir, name));
}

/** Every executable to check: installers first, then each unpacked app. */
function builtExecutables(releaseDir = RELEASE_DIR) {
  if (!fs.existsSync(releaseDir)) return [];
  const unpacked = fs
    .readdirSync(releaseDir)
    .filter((name) => /^win.*-unpacked$/.test(name))
    .map((name) => path.join(releaseDir, name));
  return [...exesIn(releaseDir), ...unpacked.flatMap(exesIn)];
}

/** The common name of a certificate subject such as `CN=Name, O=Org, C=US`. */
function commonName(subject) {
  const match = /(?:^|,\s*)CN=("([^"]+)"|[^,]+)/.exec(subject || '');
  if (!match) return null;
  return (match[2] || match[1]).trim();
}

/** Whether one signature record is a valid signature by `publisher`. */
function signedBy(record, publisher) {
  return record.Status === 'Valid' && commonName(record.Subject) === publisher;
}

/**
 * Asks PowerShell for the signature status and signer of each file.
 *
 * PSModulePath is dropped from the child's environment: when the caller
 * is PowerShell 7 (the default shell on GitHub's Windows runners) its
 * module path is inherited, and Windows PowerShell 5.1 then fails to
 * load the module that provides Get-AuthenticodeSignature.
 */
function readSignatures(files) {
  // '|' cannot appear in a Windows path, so it separates them safely.
  const env = { ...process.env, CM_VERIFY_FILES: files.join('|') };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') delete env[key];
  }
  // One tab-separated line per file. Plain text both ways, because
  // Windows PowerShell 5.1's JSON cmdlets hand an array through the
  // pipeline as a single object and serialize strings as objects.
  const script =
    "$ErrorActionPreference = 'Stop'; " +
    "$env:CM_VERIFY_FILES.Split('|') | ForEach-Object { " +
    '$s = Get-AuthenticodeSignature -LiteralPath $_; ' +
    '"{0}`t{1}`t{2}" -f $s.Path, $s.Status, $s.SignerCertificate.Subject }';
  const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env,
    encoding: 'utf8',
  });
  return parseSignatureLines(out);
}

/** Turns the `path<TAB>status<TAB>subject` lines into records. */
function parseSignatureLines(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.includes('\t'))
    .map((line) => {
      const [Path, Status, Subject = ''] = line.split('\t');
      return { Path, Status, Subject };
    });
}

module.exports = { builtExecutables, commonName, signedBy, parseSignatureLines };

if (require.main === module) {
  const required = process.env.REQUIRE_SIGNED === 'true' || !!process.env.AZURE_CLIENT_ID;
  const files = builtExecutables();
  if (!files.length) {
    console.error('verify-win-signatures: no executables found in release/');
    process.exit(1);
  }
  const records = readSignatures(files);
  if (records.length !== files.length) {
    console.error(`verify-win-signatures: read ${records.length} signatures for ${files.length} files`);
    process.exit(1);
  }
  let bad = 0;
  for (const record of records) {
    const ok = signedBy(record, SIGNING.publisherName);
    if (!ok) bad += 1;
    const name = path.relative(RELEASE_DIR, record.Path);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${record.Status} ${record.Subject || '(no signer)'}`);
  }
  if (bad && required) {
    console.error(`verify-win-signatures: ${bad} of ${records.length} not signed by "${SIGNING.publisherName}"`);
    process.exit(1);
  }
  if (bad) console.log('verify-win-signatures: signing not expected for this build; reported only.');
}
