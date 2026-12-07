// Family voice recordings for Fun Cards.
// Recordings are saved on THIS device only (in the browser's IndexedDB storage).
// When a card has a recording, tapping the word plays it. Otherwise the
// built-in phone voice reads the word.

const Recordings = (() => {
  const DB_NAME = 'fun-cards-voices';
  const STORE = 'clips';
  const clips = new Map();   // word -> { blob, url }
  let dbPromise = null;

  function openDB() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!('indexedDB' in window)) { reject(new Error('No storage')); return; }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  // Run one storage request and wait for it to finish.
  function run(mode, makeRequest) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = makeRequest(t.objectStore(STORE));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = t.onabort = () => reject(t.error);
    }));
  }

  function remember(word, blob) {
    forget(word);
    clips.set(word, { blob, url: URL.createObjectURL(blob) });
  }
  function forget(word) {
    const c = clips.get(word);
    if (c) URL.revokeObjectURL(c.url);
    clips.delete(word);
  }

  // Saved as raw bytes + type (more reliable on older iPhones than saving a Blob).
  async function put(word, blob) {
    const data = await blob.arrayBuffer();
    await run('readwrite', s => s.put({ type: blob.type, data, saved: Date.now() }, word));
    remember(word, blob);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  async function remove(word) {
    await run('readwrite', s => s.delete(word));
    forget(word);
  }

  // Load everything once when the app starts.
  const ready = (async () => {
    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readonly');
        const req = t.objectStore(STORE).openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) return;
          const v = cur.value;
          remember(cur.key, new Blob([v.data], { type: v.type }));
          cur.continue();
        };
        t.oncomplete = resolve;
        t.onerror = () => reject(t.error);
      });
    } catch (e) {
      console.log('Recordings not available:', e);
    }
  })();

  // ---------- Playback ----------
  const player = new Audio();
  player.preload = 'auto';

  function play(word) {
    const c = clips.get(word);
    if (!c) return false;
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    player.pause();
    player.src = c.url;
    player.currentTime = 0;
    player.play().catch(() => {});
    return true;
  }
  function stop() { player.pause(); }

  // ---------- Recording ----------
  let recorder = null, stream = null, chunks = [];

  function pickType() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    return ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']
      .find(t => MediaRecorder.isTypeSupported(t)) || '';
  }

  function canRecord() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  async function startRecording() {
    stop();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const type = pickType();
    recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
    chunks = [];
    recorder.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.start();
  }

  // Stops recording and gives back the finished audio.
  function stopRecording() {
    return new Promise(resolve => {
      if (!recorder) { resolve(null); return; }
      const r = recorder;
      r.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = chunks.length ? new Blob(chunks, { type: r.mimeType || chunks[0].type }) : null;
        recorder = null; stream = null; chunks = [];
        resolve(blob);
      };
      r.stop();
    });
  }

  // ---------- Backup file ----------
  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }
  function dataURLToBlob(url) {
    const [head, b64] = url.split(',');
    const type = (head.match(/^data:([^;]+)/) || [])[1] || '';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }

  async function exportJSON() {
    const out = [];
    for (const [word, c] of clips) out.push({ word, audio: await blobToDataURL(c.blob) });
    return JSON.stringify({ app: 'fun-cards', kind: 'voices', version: 1, clips: out });
  }

  async function importJSON(text) {
    const data = JSON.parse(text);
    if (!data || data.app !== 'fun-cards' || !Array.isArray(data.clips)) throw new Error('Not a Fun Cards backup');
    let n = 0;
    for (const c of data.clips) {
      if (typeof c.word !== 'string' || typeof c.audio !== 'string') continue;
      await put(c.word, dataURLToBlob(c.audio));
      n++;
    }
    return n;
  }

  return {
    ready, has: w => clips.has(w), count: () => clips.size,
    play, stop, put, remove,
    canRecord, startRecording, stopRecording,
    exportJSON, importJSON,
  };
})();
