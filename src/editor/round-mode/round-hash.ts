/** SHA-256 helpers for Round Mode in the renderer (WebCrypto). The
 *  desktop owner uses node:crypto for the same values. */

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const cache = new Map<string, string>();

/** The machine id a personal code hashes to: the first 16 bytes of the
 *  SHA-256 of its public key, base64url (the same value the desktop
 *  derives in pairing-crypto.ts `routingId`). '' for a code that is not
 *  a `cmk1.` public key. */
export async function machineIdForCode(code: string): Promise<string> {
  const trimmed = code.trim();
  const hit = cache.get(trimmed);
  if (hit !== undefined) return hit;
  let id = '';
  if (trimmed.startsWith('cmk1.')) {
    try {
      const raw = fromBase64Url(trimmed.slice('cmk1.'.length));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw as BufferSource)).subarray(0, 16);
      id = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch {
      id = '';
    }
  }
  cache.set(trimmed, id);
  return id;
}
