#!/usr/bin/env node
/**
 * Prints the electron-builder arguments that turn on Windows code
 * signing through Azure Artifact Signing, one argument per line, or
 * nothing at all when this build can't sign.
 *
 * Why arguments instead of a `win.azureSignOptions` block in
 * package.json: electron-builder refuses to build as soon as that block
 * exists and the Azure credentials are missing, which would break every
 * contributor and fork build. Passing the block only when the
 * credentials are present keeps unsigned builds working unchanged.
 *
 * A build can sign when it runs on Windows (the signing module drives
 * signtool) and the three service-principal variables are set:
 * AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET.
 *
 * `publisherName` is the certificate's common name. electron-builder
 * writes it into the packaged app-update.yml, and electron-updater then
 * accepts only updates signed by that publisher, so it must match the
 * certificate exactly.
 *
 * Callers read the output into a bash array so the space in the
 * publisher name survives:
 *
 *   SIGN_ARGS=()
 *   while IFS= read -r arg; do SIGN_ARGS+=("$arg"); done \
 *     < <(node apps/desktop/scripts/win-sign-args.cjs)
 *   npx electron-builder "${SIGN_ARGS[@]}"
 */

const SIGNING = {
  publisherName: 'Anthony Trufanov',
  endpoint: 'https://eus.codesigning.azure.net/',
  codeSigningAccountName: 'cardmirror',
  certificateProfileName: 'cardmirror-public',
};

const REQUIRED_ENV = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET'];

/** The arguments for this environment: empty when signing is unavailable. */
function winSignArgs(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return [];
  if (!REQUIRED_ENV.every((name) => env[name])) return [];
  return Object.entries(SIGNING).map(([key, value]) => `-c.win.azureSignOptions.${key}=${value}`);
}

module.exports = { winSignArgs, SIGNING };

if (require.main === module) {
  const args = winSignArgs();
  if (args.length) process.stdout.write(args.join('\n') + '\n');
}
