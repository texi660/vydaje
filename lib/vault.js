// Šifrování v zařízení. Z klíče uživatele se odvodí jeden klíč na obsah (AES-GCM) a druhý na názvy záznamů (HMAC).
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // bez I, L, O, U, aby se znaky nepletly
const utf8 = new TextEncoder();

export function toBase64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const randomId = () => [...crypto.getRandomValues(new Uint8Array(20))].map((b) => ABC[b & 31]).join('');

// 128 náhodných bitů ve 26 znacích a dva kontrolní znaky, které odhalí překlep.
async function checksum(body) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(`vydaje:${body}`)));
  return ABC[d[0] & 31] + ABC[d[1] & 31];
}
export async function newKey() {
  let n = crypto.getRandomValues(new Uint8Array(16)).reduce((sum, b) => (sum << 8n) | BigInt(b), 0n);
  let body = '';
  for (let i = 0; i < 26; i++) { body = ABC[Number(n & 31n)] + body; n >>= 5n; }
  return (body + await checksum(body)).match(/.{4}/g).join('-');
}
export async function readKey(text) {
  const s = String(text).toUpperCase().replace(/[\s\-–—]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== 28 || [...s].some((c) => !ABC.includes(c)) || s.slice(26) !== await checksum(s.slice(0, 26))) return null;
  return s.slice(0, 26);
}

// Odvozené klíče nejdou z prohlížeče vyčíst, jde je jen použít.
export async function deriveKeys(text) {
  const body = await readKey(text);
  if (!body) return null;
  const base = await crypto.subtle.importKey('raw', utf8.encode(body), 'HKDF', false, ['deriveKey']);
  const from = (info) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: utf8.encode(info) });
  return {
    enc: await crypto.subtle.deriveKey(from('vydaje obsah'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    mac: await crypto.subtle.deriveKey(from('vydaje nazvy'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
  };
}

export async function docId(keys, name) {
  const d = new Uint8Array(await crypto.subtle.sign('HMAC', keys.mac, utf8.encode(name)));
  return toBase64(d.subarray(0, 24)).replace(/\+/g, '-').replace(/\//g, '_');
}

// Umístění záznamu je součástí ověření, takže úložiště nemůže zašifrované záznamy mezi sebou prohodit.
export async function seal(keys, place, value) {
  const json = utf8.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.ceil(json.length / 256) * 256).fill(32); // mezery na konci skryjí přesnou délku
  padded.set(json);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(place) }, keys.enc, padded));
  const out = new Uint8Array(12 + body.length);
  out.set(iv);
  out.set(body, 12);
  return toBase64(out);
}
export async function unseal(keys, place, text) {
  const all = fromBase64(text);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: utf8.encode(place) }, keys.enc, all.subarray(12));
  return JSON.parse(new TextDecoder().decode(plain));
}
