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

  // The microphone stays open between words in "Record them all", so the
  // phone doesn't have to start it up (or ask permission) for every word.
  async function openMic() {
    if (stream && stream.getTracks().some(t => t.readyState === 'live')) return stream;
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    return stream;
  }
  function releaseMic() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
  }

  async function startRecording() {
    stop();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    await openMic();
    const type = pickType();
    recorder = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
    chunks = [];
    recorder.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.start();
  }

  // Stops recording and gives back the finished audio.
  // keepMic: leave the microphone on for the next word.
  function stopRecording(keepMic = false) {
    return new Promise(resolve => {
      if (!recorder) { if (!keepMic) releaseMic(); resolve(null); return; }
      const r = recorder;
      r.onstop = () => {
        if (!keepMic) releaseMic();
        const blob = chunks.length ? new Blob(chunks, { type: r.mimeType || chunks[0].type }) : null;
        recorder = null; chunks = [];
        resolve(blob);
      };
      r.stop();
    });
  }
  function isRecording() { return !!recorder; }

  // ---------- Trim the quiet parts ----------
  // Cuts the silence before and after the word (and the tap at the very end),
  // so the word plays the moment the card is tapped. Saves as a small WAV file.
  // If anything goes wrong, the original recording is kept as-is.
  async function tidy(blob) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      const buf = await new Promise((res, rej) => {
        blob.arrayBuffer().then(ab => ctx.decodeAudioData(ab, res, rej), rej);
      });
      ctx.close && ctx.close();

      const rate = buf.sampleRate;
      const len = Math.max(0, buf.length - Math.round(rate * 0.12));   // drop the "stop" tap
      const mono = new Float32Array(len);
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < len; i++) mono[i] += d[i] / buf.numberOfChannels;
      }
      let peak = 0;
      for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(mono[i]));
      if (peak < 0.01) return blob;                 // nothing but silence; leave it alone

      // Find where the voice starts and stops (in 10 ms steps).
      const step = Math.round(rate * 0.01), limit = peak * 0.12;
      const loud = i => { let m = 0; for (let j = i; j < Math.min(i + step, len); j++) m = Math.max(m, Math.abs(mono[j])); return m > limit; };
      let start = 0; while (start < len && !loud(start)) start += step;
      let end = len - step; while (end > start && !loud(end)) end -= step;
      start = Math.max(0, start - Math.round(rate * 0.08));          // a little breathing room
      end = Math.min(len, end + step + Math.round(rate * 0.2));

      // Gentle fade in/out, and turn it up so every word plays at a similar volume.
      const out = mono.slice(start, end);
      const gain = Math.min(0.9 / peak, 4);
      const fade = Math.round(rate * 0.01);
      for (let i = 0; i < out.length; i++) {
        let g = gain;
        if (i < fade) g *= i / fade;
        if (i > out.length - fade) g *= (out.length - i) / fade;
        out[i] = Math.max(-1, Math.min(1, out[i] * g));
      }
      return toWav(out, rate);
    } catch (e) {
      console.log('Trim skipped:', e);
      return blob;
    }
  }

  function toWav(samples, rate) {
    // Down to 22 kHz to keep files small; plenty for a voice.
    const target = 22050;
    const ratio = rate / target;
    const n = Math.floor(samples.length / ratio);
    const view = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, target, true); view.setUint32(28, target * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    str(36, 'data'); view.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      // average the samples that fold into this one (simple, smooth downsampling)
      const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio));
      let s = 0; for (let j = a; j < b; j++) s += samples[j] || 0;
      s /= (b - a);
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }
    return new Blob([view], { type: 'audio/wav' });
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
    canRecord, startRecording, stopRecording, isRecording, releaseMic, tidy,
    exportJSON, importJSON,
  };
})();
