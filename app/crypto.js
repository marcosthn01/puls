// Entschlüsselt data.enc.json (AES-256-GCM, PBKDF2-SHA256) – Gegenstück zu sync/crypto_box.py.
// Der abgeleitete Schlüssel wird je Salt zwischengespeichert, damit das Öffnen schnell geht.

const enc = new TextEncoder();
const b64 = (s) => {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
// In Stücken – große Inhalte (Backup mit Fotos) sprengen sonst den Aufruf-Stapel
const toB64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

export async function deriveRawKey(passphrase, saltB64, iterations) {
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: b64(saltB64), iterations, hash: 'SHA-256' },
    material,
    256,
  );
  return toB64(bits);
}

/** Hat die Antwort die Form unserer Datenbox {v, iv, data}? (z. B. nicht die HTML-Seite einer WLAN-Anmeldung) */
export const isBox = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && x.v != null && typeof x.iv === 'string' && typeof x.data === 'string';

/** Entschlüsseln. Kaputter Inhalt (kein Base64, kein JSON) meldet BAD_DATA – nicht „falsches Passwort“. */
export async function decryptBox(box, rawKeyB64) {
  let iv;
  let data;
  try {
    iv = b64(box.iv);
    data = b64(box.data);
  } catch {
    throw new Error('BAD_DATA');
  }
  const key = await crypto.subtle.importKey('raw', b64(rawKeyB64), 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  try {
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error('BAD_DATA');
  }
}

/** Entschlüsselt mit Passwort; ``cache`` ist {salt, iter, key} oder null. */
export async function openBox(box, passphrase, cache) {
  let key = cache && cache.salt === box.salt && cache.iter === box.iter ? cache.key : null;
  if (key) {
    try {
      return { data: await decryptBox(box, key), cache };
    } catch (e) {
      if (e.message === 'BAD_DATA') throw e;
      key = null;
    }
  }
  if (!passphrase) throw new Error('NEED_PASSPHRASE');
  key = await deriveRawKey(passphrase, box.salt, box.iter);
  try {
    const data = await decryptBox(box, key);
    return { data, cache: { salt: box.salt, iter: box.iter, key } };
  } catch (e) {
    throw new Error(e.message === 'BAD_DATA' ? 'BAD_DATA' : 'WRONG_PASSPHRASE');
  }
}

/** Verschlüsselt ein Objekt mit dem gespeicherten Schlüssel ({salt, iter, key}) – lesbar für sync/crypto_box.py. */
export async function sealBox(obj, cache) {
  if (!cache?.key) throw new Error('NO_KEY');
  const key = await crypto.subtle.importKey('raw', b64(cache.key), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return { v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter: cache.iter, salt: cache.salt, iv: toB64(iv), data: toB64(data) };
}

/** Neuen Schlüssel ({salt, iter, key}) mit eigenem Salt aus einem Passwort ableiten – z. B. für Demo-Backups. */
export async function newKey(passphrase, iterations = 600000) {
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, iter: iterations, key: await deriveRawKey(passphrase, salt, iterations) };
}
