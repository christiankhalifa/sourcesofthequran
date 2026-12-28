// Web Push with nothing but WebCrypto, so the same file runs in the Edge Function (Deno) and in the check (Node).
// Message encryption is RFC 8291 (aes128gcm); the sender's signature is RFC 8292 (VAPID).
const enc = new TextEncoder();
export const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
export const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
export const hkdf = async (salt, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), len * 8));
const P256 = { name: 'ECDH', namedCurve: 'P-256' };

// The only places a subscription may point: the push services of Chrome/Android, Firefox, Edge/Windows and Safari.
// Anything else is refused, so nobody can make the server call an address of their choosing.
export const PUSH_HOSTS = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9-]+\.push\.apple\.com)\//;

// `fixed` pins the random parts and exists only so the check can replay the RFC's own example.
export async function encrypt(sub, text, fixed) {
  const ua = unb64u(sub.p256dh), kp = fixed?.kp ?? await crypto.subtle.generateKey(P256, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', ua, P256, false, []) }, kp.privateKey, 256));
  const ikm = await hkdf(unb64u(sub.auth), shared, cat(enc.encode('WebPush: info\0'), ua, as), 32);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, cat(enc.encode(text), new Uint8Array([2]))));   // 2 marks the last record
  return cat(salt, new Uint8Array([0, 0, 16, 0, as.length]), as, body);   // salt, record size 4096, key length, key, message
}

export async function vapid(endpoint, jwk, subject) {
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = o => b64u(enc.encode(JSON.stringify(o)));
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${b64u(cat(new Uint8Array([4]), unb64u(jwk.x), unb64u(jwk.y)))}`;
}

export const send = async (sub, payload, jwk, subject) => fetch(sub.endpoint, {
  method: 'POST', body: await encrypt(sub, JSON.stringify(payload)),
  headers: { Authorization: await vapid(sub.endpoint, jwk, subject), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400' },
});
