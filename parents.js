// Parents area: record your own voice for each card.
// Opens only after holding the 👪 Parents button for 3 seconds, so kids
// don't wander in by accident.

(() => {
  const HOLD_MS = 3000;
  const MAX_RECORD_MS = 8000;   // recording stops by itself after 8 seconds

  const parentsBtn = $('parentsBtn'), labelEl = parentsBtn.querySelector('.label');
  const panel = $('parents'), listEl = $('wordList'), countEl2 = $('recCount');
  const statusEl = $('pStatus'), onlyMissing = $('onlyMissing');

  // Every word from every deck, once each, in ABC order.
  const ALL = [...new Set(DECKS.flatMap(d => d.words))]
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

  // ---------- Hold-to-open button ----------
  let holdTimer = null, hintTimer = null;

  function setLabel(text) { labelEl.textContent = text; }

  parentsBtn.addEventListener('pointerdown', e => {
    e.preventDefault();
    try { parentsBtn.setPointerCapture(e.pointerId); } catch {}
    clearTimeout(hintTimer);
    setLabel('Keep holding…');
    parentsBtn.classList.add('holding');
    holdTimer = setTimeout(() => { endHold(); openPanel(); }, HOLD_MS);
  });
  function endHold() {
    clearTimeout(holdTimer); holdTimer = null;
    parentsBtn.classList.remove('holding');
    setLabel('👪 Parents');
  }
  function letGoEarly() {
    if (!holdTimer) return;
    endHold();
    setLabel('Hold for 3 seconds');
    hintTimer = setTimeout(() => setLabel('👪 Parents'), 1600);
  }
  parentsBtn.addEventListener('pointerup', letGoEarly);
  parentsBtn.addEventListener('pointercancel', letGoEarly);
  parentsBtn.addEventListener('contextmenu', e => e.preventDefault());
  // Keyboard users: hold Enter/Space isn't practical, so a long press isn't required there.
  parentsBtn.addEventListener('click', e => { if (e.detail === 0) openPanel(); });

  // ---------- Panel ----------
  async function openPanel() {
    await Recordings.ready;
    panel.classList.remove('hidden');
    panel.scrollTop = 0;
    showStatus(Recordings.canRecord() ? '' :
      'This browser can’t record audio. On iPhone or iPad, open Fun Cards in Safari.');
    render();
  }
  async function closePanel() {
    if (recordingWord) await finishRecording(false);
    Recordings.stop();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    panel.classList.add('hidden');
  }
  $('parentsDone').addEventListener('click', closePanel);
  onlyMissing.addEventListener('change', render);

  function showStatus(text) {
    statusEl.textContent = text;
    statusEl.classList.toggle('hidden', !text);
  }

  function render() {
    const done = ALL.filter(w => Recordings.has(w)).length;
    countEl2.textContent = `🎙️ ${done} of ${ALL.length} recorded`;
    listEl.innerHTML = '';
    const words = onlyMissing.checked ? ALL.filter(w => !Recordings.has(w) || w === recordingWord) : ALL;
    if (!words.length) {
      const li = document.createElement('li');
      li.className = 'p-empty';
      li.textContent = '🎉 Every word has a recording!';
      listEl.appendChild(li);
      return;
    }
    words.forEach(w => listEl.appendChild(row(w)));
  }

  function row(word) {
    const has = Recordings.has(word);
    const li = document.createElement('li');
    li.dataset.word = word;
    if (word === recordingWord) li.classList.add('recording');

    const name = document.createElement('span');
    name.className = 'w'; name.textContent = word;

    const tag = document.createElement('span');
    tag.className = 'tag' + (has ? ' yes' : '');
    tag.textContent = word === recordingWord ? 'Recording…' : (has ? 'Your voice' : 'Built-in voice');

    const playB = button('▶', 'Play ' + word, () => {
      if (!Recordings.play(word)) say(word);
    });
    playB.disabled = !!recordingWord;

    const recB = button(word === recordingWord ? '⏹' : '🎙️',
      (word === recordingWord ? 'Stop recording ' : 'Record ') + word, () => {
        if (word === recordingWord) finishRecording(true);
        else beginRecording(word);
      });
    recB.classList.add('rec');
    recB.disabled = !Recordings.canRecord() || (!!recordingWord && word !== recordingWord);

    const delB = button('🗑', 'Delete recording for ' + word, async () => {
      // Two taps to delete: the first asks "Delete?", the second deletes.
      if (!delB.classList.contains('confirm')) {
        delB.classList.add('confirm'); delB.textContent = 'Delete?';
        setTimeout(() => { delB.classList.remove('confirm'); delB.textContent = '🗑'; }, 3000);
        return;
      }
      await Recordings.remove(word);
      render();
    });
    delB.classList.add('del');
    delB.disabled = !has || !!recordingWord;
    delB.style.visibility = has ? 'visible' : 'hidden';

    li.append(name, tag, playB, recB, delB);
    return li;
  }

  function button(text, label, onClick) {
    const b = document.createElement('button');
    b.textContent = text;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', onClick);
    return b;
  }

  // ---------- Recording ----------
  let recordingWord = null, autoStop = null;

  async function beginRecording(word) {
    showStatus('');
    try {
      await Recordings.startRecording();
    } catch (e) {
      showStatus('The microphone isn’t available. Check that Fun Cards (or Safari) is allowed to use the microphone in Settings, then try again.');
      return;
    }
    recordingWord = word;
    autoStop = setTimeout(() => finishRecording(true), MAX_RECORD_MS);
    render();
    const li = listEl.querySelector(`li[data-word="${CSS.escape(word)}"]`);
    if (li) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function finishRecording(keep) {
    clearTimeout(autoStop);
    const word = recordingWord;
    recordingWord = null;
    const blob = await Recordings.stopRecording();
    if (keep && word && blob && blob.size > 0) {
      try {
        await Recordings.put(word, blob);
        Recordings.play(word);   // play it back right away so you can hear how it came out
      } catch (e) {
        showStatus('Couldn’t save that recording. Try again.');
      }
    }
    if (!panel.classList.contains('hidden')) render();
  }

  // ---------- Backup ----------
  $('exportBtn').addEventListener('click', async () => {
    if (!Recordings.count()) { showStatus('There are no recordings to back up yet.'); return; }
    showStatus('Getting your backup ready…');
    try {
      const json = await Recordings.exportJSON();
      const file = new File([json], 'fun-cards-voices.json', { type: 'application/json' });
      showStatus('');
      // On iPhone/iPad this opens the Share sheet (Save to Files, AirDrop, Messages…).
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'Fun Cards voices' }); return; }
        catch (e) { if (e.name === 'AbortError') return; }
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    } catch (e) {
      showStatus('Couldn’t make the backup. Try again.');
    }
  });

  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    showStatus('Loading backup…');
    try {
      const n = await Recordings.importJSON(await f.text());
      showStatus(`Loaded ${n} recording${n === 1 ? '' : 's'}.`);
    } catch (err) {
      showStatus('That file isn’t a Fun Cards backup.');
    }
    render();
  });
})();
