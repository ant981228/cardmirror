import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { winSignArgs, SIGNING } = require('../../apps/desktop/scripts/win-sign-args.cjs') as {
  winSignArgs: (platform?: string, env?: Record<string, string | undefined>) => string[];
  SIGNING: Record<string, string>;
};
const { builtExecutables, commonName, signedBy, parseSignatureLines } = require(
  '../../apps/desktop/scripts/verify-win-signatures.cjs',
) as {
  builtExecutables: (releaseDir?: string) => string[];
  commonName: (subject: string | null | undefined) => string | null;
  signedBy: (record: { Status: string; Subject: string }, publisher: string) => boolean;
  parseSignatureLines: (text: string) => { Path: string; Status: string; Subject: string }[];
};

const CREDS = { AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's' };

describe('win-sign-args', () => {
  it('prints one electron-builder argument per signing setting on Windows with credentials', () => {
    const args = winSignArgs('win32', CREDS);
    expect(args).toHaveLength(Object.keys(SIGNING).length);
    expect(args).toContain(`-c.win.azureSignOptions.publisherName=${SIGNING.publisherName}`);
    expect(args).toContain(`-c.win.azureSignOptions.endpoint=${SIGNING.endpoint}`);
    expect(args.every((a) => a.startsWith('-c.win.azureSignOptions.'))).toBe(true);
  });

  it('prints nothing off Windows, so mac and linux builds are untouched', () => {
    expect(winSignArgs('darwin', CREDS)).toEqual([]);
    expect(winSignArgs('linux', CREDS)).toEqual([]);
  });

  it('prints nothing when any credential is missing, leaving the build unsigned', () => {
    for (const missing of Object.keys(CREDS)) {
      expect(winSignArgs('win32', { ...CREDS, [missing]: '' })).toEqual([]);
    }
    expect(winSignArgs('win32', {})).toEqual([]);
  });
});

describe('verify-win-signatures helpers', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('reads the common name out of a certificate subject', () => {
    expect(commonName('CN=Jane Doe, O=Jane Doe, L=Town, S=nh, C=US')).toBe('Jane Doe');
    expect(commonName('O=Org, CN=Jane Doe, C=US')).toBe('Jane Doe');
    expect(commonName('CN="Doe, Jane", O=Org')).toBe('Doe, Jane');
    expect(commonName('')).toBeNull();
    expect(commonName(null)).toBeNull();
  });

  it('accepts only a valid signature by the expected publisher', () => {
    expect(signedBy({ Status: 'Valid', Subject: 'CN=Jane Doe, C=US' }, 'Jane Doe')).toBe(true);
    expect(signedBy({ Status: 'NotSigned', Subject: '' }, 'Jane Doe')).toBe(false);
    expect(signedBy({ Status: 'Valid', Subject: 'CN=Someone Else, C=US' }, 'Jane Doe')).toBe(false);
    expect(signedBy({ Status: 'HashMismatch', Subject: 'CN=Jane Doe, C=US' }, 'Jane Doe')).toBe(false);
  });

  it('collects installers and the unpacked app executables, and nothing else', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-winsig-'));
    const touch = (rel: string) => {
      const file = path.join(dir!, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '');
    };
    touch('CardMirror-Setup-1.0.0.exe');
    touch('CardMirror-Setup-1.0.0.exe.blockmap');
    touch('latest.yml');
    touch('win-unpacked/CardMirror.exe');
    touch('win-unpacked/resources/elevate.exe');
    touch('win-arm64-unpacked/CardMirror.exe');
    touch('mac-universal/CardMirror.app/Contents/Info.plist');

    const found = builtExecutables(dir).map((f) => path.relative(dir!, f).split(path.sep).join('/'));
    expect(found.sort()).toEqual(
      ['CardMirror-Setup-1.0.0.exe', 'win-arm64-unpacked/CardMirror.exe', 'win-unpacked/CardMirror.exe'].sort(),
    );
  });

  it('parses one record per signature line, with or without a signer', () => {
    const text =
      'C:\\r\\Setup.exe\tValid\tCN=Jane Doe, O=Jane Doe, C=US\r\n' +
      'C:\\r\\win-unpacked\\App.exe\tNotSigned\t\r\n' +
      '\r\n';
    expect(parseSignatureLines(text)).toEqual([
      { Path: 'C:\\r\\Setup.exe', Status: 'Valid', Subject: 'CN=Jane Doe, O=Jane Doe, C=US' },
      { Path: 'C:\\r\\win-unpacked\\App.exe', Status: 'NotSigned', Subject: '' },
    ]);
  });

  it('finds nothing when there is no release directory', () => {
    expect(builtExecutables(path.join(os.tmpdir(), 'cm-winsig-missing-dir'))).toEqual([]);
  });
});
