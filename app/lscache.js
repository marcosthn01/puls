// localStorage mit Zwischenspeicher: jeder Schlüssel wird nur einmal aus dem Speicher gelesen.
// get liefert wie bisher bei jedem Aufruf eine eigene Kopie (Änderungen ohne set landen nie unbemerkt im Speicher).
// shared liefert für große, nur gelesene Werte (Tagebuch) dasselbe Objekt, bis sich der Eintrag ändert –
// so wird es nicht bei jedem Neuzeichnen mehrfach entpackt. Dieses Objekt nie verändern, immer mit set speichern.

/** ``storage`` liefert den Speicher (Standard: localStorage; in Tests ein Ersatz). */
export function cachedStorage(storage = () => globalThis.localStorage) {
  const cache = new Map(); // Schlüssel → { raw: Text oder null, val?: entpackter Wert }
  const entry = (k) => {
    let e = cache.get(k);
    if (!e) {
      let raw = null;
      try {
        raw = storage().getItem(k);
      } catch {
        /* privater Modus: wie leer */
      }
      e = { raw };
      cache.set(k, e);
    }
    return e;
  };
  const parse = (raw) => {
    if (raw == null) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null; // kaputter Eintrag: wie leer
    }
  };
  return {
    get(k, fallback = null) {
      const v = parse(entry(k).raw);
      return v == null ? fallback : v;
    },
    /** Wie get, aber dasselbe Objekt, solange sich der Eintrag nicht ändert – nur lesen! */
    shared(k, fallback = null) {
      const e = entry(k);
      if (!('val' in e)) e.val = parse(e.raw);
      return e.val == null ? fallback : e.val;
    },
    set(k, v) {
      try {
        const text = JSON.stringify(v);
        storage().setItem(k, text);
        cache.set(k, { raw: text === undefined ? null : text });
      } catch {
        cache.delete(k); // privater Modus oder voll: beim nächsten Lesen gilt, was wirklich gespeichert ist
      }
    },
    del(k) {
      cache.delete(k);
      try {
        storage().removeItem(k);
      } catch {
        /* egal */
      }
    },
    /** Nach Schreiben an diesem Speicher vorbei (anderes Modul, anderer Tab): ``k`` neu lesen, ohne ``k`` alles. */
    forget(k) {
      if (k == null) cache.clear();
      else cache.delete(k);
    },
  };
}
