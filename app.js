(() => {
  const FRET_COLORS = ['#2ecc71', '#ff4757', '#ffd32a', '#1e90ff', '#ff7f27'];
  const FRET_GLOW = ['rgba(46,204,113,0.6)', 'rgba(255,71,87,0.6)', 'rgba(255,211,42,0.6)', 'rgba(30,144,255,0.6)', 'rgba(255,127,39,0.6)'];
  const KEY_MAP = { a: 0, s: 1, j: 2, k: 3, l: 4, '1': 0, '2': 1, '3': 2, '4': 3, '5': 4 };

  // DOM Elements
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const ytUrlInput = document.getElementById('ytUrl');
  const btnYtDownload = document.getElementById('btnYtDownload');
  const ytStatusBadge = document.getElementById('ytStatusBadge');
  const ytHint = document.getElementById('ytHint');

  const statsCard = document.getElementById('statsCard');
  const statBpm = document.getElementById('statBpm');
  const statOffset = document.getElementById('statOffset');
  const statNotes = document.getElementById('statNotes');
  const statNps = document.getElementById('statNps');

  const songNameInput = document.getElementById('songName');
  const songArtistInput = document.getElementById('songArtist');
  const songGenreInput = document.getElementById('songGenre');
  const songCharterInput = document.getElementById('songCharter');
  const bpmInput = document.getElementById('bpmInput');
  const offsetInput = document.getElementById('offsetInput');
  const sensitivityInput = document.getElementById('sensitivityInput');
  const sensVal = document.getElementById('sensVal');

  const btnBpmHalf = document.getElementById('btnBpmHalf');
  const btnBpmDouble = document.getElementById('btnBpmDouble');
  const btnTapBpm = document.getElementById('btnTapBpm');
  const btnOffMinus = document.getElementById('btnOffMinus');
  const btnOffPlus = document.getElementById('btnOffPlus');
  const btnRegenerate = document.getElementById('btnRegenerate');

  const btnSaveFolder = document.getElementById('btnSaveFolder');
  const btnExportChart = document.getElementById('btnExportChart');
  const btnExportIni = document.getElementById('btnExportIni');
  const chPathBox = document.getElementById('chPathBox');
  const chPathText = document.getElementById('chPathText');

  const canvas = document.getElementById('highwayCanvas');
  const ctx = canvas.getContext('2d');
  const wfCanvas = document.getElementById('waveformCanvas');
  const wfCtx = wfCanvas.getContext('2d');

  const trimStartLabel = document.getElementById('trimStartLabel');
  const trimEndLabel = document.getElementById('trimEndLabel');
  const trimDurLabel = document.getElementById('trimDurLabel');
  const btnSetStart = document.getElementById('btnSetStart');
  const btnSetEnd = document.getElementById('btnSetEnd');
  const btnApplyTrim = document.getElementById('btnApplyTrim');
  const btnResetTrim = document.getElementById('btnResetTrim');

  const emptyOverlay = document.getElementById('emptyOverlay');
  const loadingOverlay = document.getElementById('loadingOverlay');
  const loadingText = document.getElementById('loadingText');
  const hudCombo = document.getElementById('hudCombo');
  const comboNum = document.getElementById('comboNum');

  const chkAutoPlay = document.getElementById('chkAutoPlay');
  const diffBtns = document.querySelectorAll('.diff-btn');
  const btnPlayPause = document.getElementById('btnPlayPause');
  const btnStop = document.getElementById('btnStop');
  const timeDisplay = document.getElementById('timeDisplay');
  const volumeBar = document.getElementById('volumeBar');
  const toastEl = document.getElementById('toast');

  // Audio & App State
  let audioCtx = null;
  let gainNode = null;
  let audioBuffer = null;
  let rawAudioBytes = null;
  let audioExt = '.mp3';
  let sourceNode = null;
  let isPlaying = false;
  let startTime = 0;
  let pauseOffset = 0;
  let animFrameId = null;

  // Original backup for Undo Trim
  let origAudioBuffer = null;
  let origRawAudioBytes = null;
  let origAudioExt = '.mp3';
  let origAnalysis = null;
  let origBpm = 120;
  let origOffsetMs = 0;
  let trimStart = 0;
  let trimEnd = 0;
  let isTrimmed = false;

  let analysisResult = null;
  let chartData = null;
  let currentDiff = 'ExpertSingle';
  let tapTimes = [];

  // Visual Hit / Play state
  const pressedFrets = [false, false, false, false, false];
  const flareTimers = [0, 0, 0, 0, 0];
  let combo = 0;
  const hitNoteSet = new Set();
  let lastAutoCheckTime = -1;
  let isDesktopHost = false;
  let hasYtDlp = false;
  let detectedChSongs = '';
  let toastTimer = null;

  function showToast(msg, type = 'info', duration = 3500) {
    toastEl.textContent = msg;
    toastEl.className = `toast ${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), duration);
  }

  function formatTime(sec) {
    const sTotal = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(sTotal / 60);
    const s = sTotal % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function formatTimePrecise(sec) {
    const val = Math.max(0, sec || 0);
    const m = Math.floor(val / 60);
    const s = Math.floor(val % 60);
    const d = Math.floor((val - Math.floor(val)) * 10);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${d}`;
  }

  function hasPendingTrim() {
    if (!audioBuffer) return false;
    return trimStart > 0.08 || trimEnd < audioBuffer.duration - 0.08;
  }

  function updateTrimUI() {
    if (!audioBuffer) {
      trimStartLabel.textContent = '00:00.0';
      trimEndLabel.textContent = '00:00.0';
      trimDurLabel.textContent = 'Duração: 00:00.0';
      btnSetStart.disabled = true;
      btnSetEnd.disabled = true;
      btnApplyTrim.disabled = true;
      btnResetTrim.classList.add('hidden');
      return;
    }
    trimStartLabel.textContent = formatTimePrecise(trimStart);
    trimEndLabel.textContent = formatTimePrecise(trimEnd);
    trimDurLabel.textContent = `Duração: ${formatTimePrecise(Math.max(0, trimEnd - trimStart))}`;
    btnSetStart.disabled = false;
    btnSetEnd.disabled = false;
    btnApplyTrim.disabled = !hasPendingTrim();
    if (isTrimmed) btnResetTrim.classList.remove('hidden');
    else btnResetTrim.classList.add('hidden');
  }

  function getCurrentTime() {
    if (!audioBuffer) return 0;
    if (isPlaying && audioCtx) {
      return Math.min(audioBuffer.duration, Math.max(0, audioCtx.currentTime - startTime));
    }
    return pauseOffset;
  }

  function getAudioFilename() {
    // Clone Hero supports song.mp3, song.ogg, song.wav, song.opus, etc.
    const allowed = ['.mp3', '.ogg', '.wav', '.m4a', '.flac'];
    const ext = allowed.includes(audioExt.toLowerCase()) ? audioExt.toLowerCase() : '.mp3';
    return 'song' + ext;
  }

  function getMeta() {
    return {
      name: songNameInput.value.trim() || 'Minha Música',
      artist: songArtistInput.value.trim() || 'Desconhecido',
      genre: songGenreInput.value.trim() || 'Rock',
      charter: songCharterInput.value.trim() || 'Clone Hero Charter',
      bpm: Math.max(40, Math.min(300, parseFloat(bpmInput.value) || 120)),
      offsetMs: parseFloat(offsetInput.value) || 0,
      durationSec: audioBuffer ? audioBuffer.duration : 0,
      previewStartMs: analysisResult ? analysisResult.previewStartMs : 0,
      audioFilename: getAudioFilename(),
    };
  }

  function parseFilenameMeta(filename) {
    const base = filename.replace(/\.[^/.]+$/, '').replace(/_/g, ' ').trim();
    const parts = base.split(/\s+[-–]\s+/);
    if (parts.length >= 2) {
      songArtistInput.value = parts[0].trim();
      songNameInput.value = parts.slice(1).join(' - ').trim();
    } else {
      songNameInput.value = base;
    }
  }

  function isTickInStarPower(tick, spList) {
    if (!spList) return false;
    for (const sp of spList) {
      if (tick >= sp.tick && tick <= sp.tick + sp.length) return true;
    }
    return false;
  }

  // Desktop Host Integration (heartbeat, yt-dlp check, Clone Hero folder detection)
  async function initDesktopHost() {
    try {
      const res = await fetch('/api/info', { cache: 'no-store' });
      if (!res.ok) throw new Error('no host');
      const info = await res.json();
      isDesktopHost = true;
      hasYtDlp = !!info.hasYtDlp;
      detectedChSongs = info.cloneHeroSongs || '';

      if (hasYtDlp) {
        ytStatusBadge.textContent = 'yt-dlp pronto';
        ytStatusBadge.className = 'badge badge-ok';
      } else {
        ytStatusBadge.textContent = 'use MP3';
        ytStatusBadge.className = 'badge badge-muted';
      }

      if (detectedChSongs) {
        chPathText.textContent = detectedChSongs;
        chPathBox.classList.remove('hidden');
      }

      // Heartbeat keeps server alive while window is open
      setInterval(() => {
        fetch('/api/ping', { method: 'POST' }).catch(() => {});
      }, 2000);
    } catch {
      isDesktopHost = false;
      ytStatusBadge.textContent = 'modo local';
      ytStatusBadge.className = 'badge badge-muted';
    }
  }

  // File Input & Drag/Drop
  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files.length) handleFile(fileInput.files[0]);
  });

  // YouTube Download Button
  btnYtDownload.addEventListener('click', async () => {
    const url = ytUrlInput.value.trim();
    if (!url) {
      showToast('Cole um link do YouTube primeiro.', 'error');
      return;
    }
    if (!isDesktopHost || !hasYtDlp) {
      ytHint.classList.remove('hidden');
      ytHint.innerHTML =
        'Para baixar direto do YouTube, instale o <b>yt-dlp</b> (<code>winget install yt-dlp.yt-dlp</code> e <code>ffmpeg</code>) e reabra o app — ou baixe o MP3 e arraste acima!';
      showToast('yt-dlp não encontrado no PC. Arraste o arquivo MP3 na área acima.', 'error', 5000);
      return;
    }

    loadingText.textContent = 'Baixando áudio do YouTube...';
    loadingOverlay.classList.remove('hidden');
    btnYtDownload.disabled = true;

    try {
      const res = await fetch('/api/yt-download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Falha ao baixar áudio do YouTube.');
      }
      const binRes = await fetch('/api/yt-audio');
      if (!binRes.ok) throw new Error('Falha ao carregar áudio baixado.');
      const arrBuf = await binRes.arrayBuffer();
      const fakeName = (data.title || 'YouTube Song') + '.mp3';
      await loadAudioArrayBuffer(arrBuf, fakeName);
      showToast('Áudio do YouTube baixado e analisado!', 'success');
    } catch (err) {
      showToast(err.message || 'Erro ao baixar do YouTube.', 'error', 5000);
      loadingOverlay.classList.add('hidden');
    } finally {
      btnYtDownload.disabled = false;
    }
  });

  async function handleFile(file) {
    const arrayBuffer = await file.arrayBuffer();
    await loadAudioArrayBuffer(arrayBuffer, file.name);
  }

  async function loadAudioArrayBuffer(arrayBuffer, filename) {
    stopAudio();
    if (!audioCtx) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      gainNode = audioCtx.createGain();
      gainNode.gain.value = parseFloat(volumeBar.value);
      gainNode.connect(audioCtx.destination);
    }

    const dotIdx = filename.lastIndexOf('.');
    audioExt = dotIdx >= 0 ? filename.slice(dotIdx) : '.mp3';
    parseFilenameMeta(filename);
    rawAudioBytes = new Uint8Array(arrayBuffer.slice(0));

    dropZone.classList.add('has-file');
    dropZone.querySelector('p').innerHTML = `<strong>${escapeHtml(filename)}</strong>`;
    dropZone.querySelector('.hint').textContent = 'Clique ou arraste outro arquivo para trocar';

    emptyOverlay.classList.add('hidden');
    loadingText.textContent = 'Decodificando áudio e detectando BPM, tempo e notas...';
    loadingOverlay.classList.remove('hidden');

    try {
      audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
      timeDisplay.textContent = `00:00 / ${formatTime(audioBuffer.duration)}`;

      // Yield briefly so spinner paints before FFT analysis
      await new Promise((r) => setTimeout(r, 30));
      runAnalysis(true);

      // Save original untouched version for Undo Trim
      origAudioBuffer = audioBuffer;
      origRawAudioBytes = rawAudioBytes;
      origAudioExt = audioExt;
      origAnalysis = analysisResult;
      origBpm = parseFloat(bpmInput.value) || analysisResult.bpm;
      origOffsetMs = parseFloat(offsetInput.value) || analysisResult.offsetMs;
      trimStart = 0;
      trimEnd = audioBuffer.duration;
      isTrimmed = false;
      updateTrimUI();
      drawWaveform();

      btnRegenerate.disabled = false;
      btnSaveFolder.disabled = false;
      btnExportChart.disabled = false;
      btnExportIni.disabled = false;
      btnPlayPause.disabled = false;
      btnStop.disabled = false;
      statsCard.classList.remove('hidden');
      showToast(`Pronto! ${analysisResult.bpm} BPM detectado com offset ${analysisResult.offsetMs} ms.`, 'success');
    } catch (err) {
      showToast('Não foi possível abrir esse áudio. Tente um MP3, WAV ou OGG válido.', 'error', 5000);
      console.error(err);
      emptyOverlay.classList.remove('hidden');
    } finally {
      loadingOverlay.classList.add('hidden');
    }
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function runAnalysis(updateSyncFields = false) {
    if (!audioBuffer) return;
    const sensitivity = parseFloat(sensitivityInput.value) || 1.35;
    analysisResult = AudioAnalyzer.analyze(audioBuffer, sensitivity);

    if (updateSyncFields) {
      bpmInput.value = analysisResult.bpm;
      offsetInput.value = analysisResult.offsetMs;
    }

    rebuildChartOnly();
  }

  function rebuildChartOnly() {
    if (!analysisResult) return;
    const meta = getMeta();
    chartData = ChartGenerator.generateChartData(analysisResult.onsets, meta);
    hitNoteSet.clear();
    combo = 0;
    updateComboHud();
    updateStats();
    drawHighway();
    drawWaveform();
  }

  function updateStats() {
    if (!chartData || !audioBuffer) return;
    const meta = getMeta();
    const diff = chartData[currentDiff];
    const count = diff ? diff.notes.length : 0;
    const eventCount = diff ? diff.eventCount : 0;
    const nps = audioBuffer.duration > 0 ? (eventCount / audioBuffer.duration).toFixed(1) : '0.0';

    statBpm.textContent = meta.bpm;
    statOffset.textContent = `${meta.offsetMs}ms`;
    statNotes.textContent = count;
    statNps.textContent = nps;
  }

  // Live Controls
  sensitivityInput.addEventListener('input', () => {
    sensVal.textContent = parseFloat(sensitivityInput.value).toFixed(2);
  });
  sensitivityInput.addEventListener('change', () => {
    if (audioBuffer) runAnalysis(false);
  });

  btnRegenerate.addEventListener('click', () => {
    if (!audioBuffer) return;
    runAnalysis(false);
    showToast('Chart atualizado com os novos ajustes!', 'success', 2000);
  });

  bpmInput.addEventListener('change', () => {
    if (analysisResult) rebuildChartOnly();
  });
  offsetInput.addEventListener('change', () => {
    if (analysisResult) rebuildChartOnly();
  });

  btnBpmHalf.addEventListener('click', () => {
    const v = parseFloat(bpmInput.value) || 120;
    bpmInput.value = Math.max(40, Math.round((v / 2) * 10) / 10);
    if (analysisResult) rebuildChartOnly();
  });
  btnBpmDouble.addEventListener('click', () => {
    const v = parseFloat(bpmInput.value) || 120;
    bpmInput.value = Math.min(300, Math.round(v * 2 * 10) / 10);
    if (analysisResult) rebuildChartOnly();
  });
  btnOffMinus.addEventListener('click', () => {
    offsetInput.value = (parseFloat(offsetInput.value) || 0) - 10;
    if (analysisResult) rebuildChartOnly();
  });
  btnOffPlus.addEventListener('click', () => {
    offsetInput.value = (parseFloat(offsetInput.value) || 0) + 10;
    if (analysisResult) rebuildChartOnly();
  });

  btnTapBpm.addEventListener('click', () => {
    const now = performance.now();
    if (tapTimes.length && now - tapTimes[tapTimes.length - 1] > 2000) tapTimes = [];
    tapTimes.push(now);
    if (tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < tapTimes.length; i++) sum += tapTimes[i] - tapTimes[i - 1];
      const bpm = Math.round((60000 / (sum / (tapTimes.length - 1))) * 10) / 10;
      bpmInput.value = Math.max(40, Math.min(300, bpm));
      if (analysisResult) rebuildChartOnly();
    }
  });

  // Difficulty switcher
  diffBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      diffBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentDiff = btn.dataset.diff;
      hitNoteSet.clear();
      combo = 0;
      updateComboHud();
      updateStats();
      drawHighway();
    });
  });

  // Volume
  volumeBar.addEventListener('input', () => {
    if (gainNode) gainNode.gain.value = parseFloat(volumeBar.value);
  });

  // Keyboard play mode (A S J K L or 1 2 3 4 5)
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'Space' && audioBuffer) {
      e.preventDefault();
      if (isPlaying) pauseAudio();
      else playAudio();
      return;
    }
    const key = e.key.toLowerCase();
    if (key in KEY_MAP && !e.repeat) {
      const fret = KEY_MAP[key];
      pressedFrets[fret] = true;
      if (!chkAutoPlay.checked && isPlaying) {
        tryManualHit(fret);
      }
      if (!isPlaying) drawHighway();
    }
  });
  window.addEventListener('keyup', (e) => {
    const key = e.key.toLowerCase();
    if (key in KEY_MAP) {
      pressedFrets[KEY_MAP[key]] = false;
      if (!isPlaying) drawHighway();
    }
  });

  function tryManualHit(fret) {
    if (!chartData) return;
    const now = getCurrentTime();
    const notes = chartData[currentDiff].notes;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.fret !== fret || hitNoteSet.has(i)) continue;
      if (Math.abs(n.time - now) <= 0.13) {
        hitNoteSet.add(i);
        flareTimers[fret] = 1.0;
        combo++;
        updateComboHud();
        return;
      }
    }
  }

  function updateComboHud() {
    if (combo >= 3) {
      comboNum.textContent = combo;
      hudCombo.classList.remove('hidden');
    } else {
      hudCombo.classList.add('hidden');
    }
  }

  // Transport Controls
  btnPlayPause.addEventListener('click', () => {
    if (!audioBuffer) return;
    if (isPlaying) pauseAudio();
    else playAudio();
  });
  btnStop.addEventListener('click', stopAudio);

  function seekTo(timeSec) {
    if (!audioBuffer) return;
    const target = Math.max(0, Math.min(audioBuffer.duration, timeSec));
    const wasPlaying = isPlaying;
    if (wasPlaying) pauseAudio();
    pauseOffset = target;
    hitNoteSet.clear();
    lastAutoCheckTime = target;
    timeDisplay.textContent = `${formatTime(target)} / ${formatTime(audioBuffer.duration)}`;
    drawHighway();
    drawWaveform();
    if (wasPlaying) playAudio();
  }

  // Audio Trimming Helpers (100% local, zero ffmpeg required)
  function computePeaksFromBuffer(buffer, targetBuckets = 1000) {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
    const len = ch0.length;
    const peaks = new Float32Array(targetBuckets);
    const step = Math.max(1, Math.floor(len / targetBuckets));
    let globalMax = 0.001;
    for (let b = 0; b < targetBuckets; b++) {
      const start = b * step;
      const end = Math.min(len, start + step);
      let maxVal = 0;
      for (let i = start; i < end; i += 2) {
        const v = ch1 ? (Math.abs(ch0[i]) + Math.abs(ch1[i])) * 0.5 : Math.abs(ch0[i]);
        if (v > maxVal) maxVal = v;
      }
      peaks[b] = maxVal;
      if (maxVal > globalMax) globalMax = maxVal;
    }
    for (let b = 0; b < targetBuckets; b++) peaks[b] /= globalMax;
    return peaks;
  }

  function sliceAudioBuffer(buffer, startSec, endSec) {
    const sr = buffer.sampleRate;
    const startSample = Math.max(0, Math.min(buffer.length - 1, Math.floor(startSec * sr)));
    const endSample = Math.max(startSample + 1, Math.min(buffer.length, Math.floor(endSec * sr)));
    const frameCount = endSample - startSample;
    const numCh = buffer.numberOfChannels;
    const out = audioCtx.createBuffer(numCh, frameCount, sr);
    const fadeInSamples = Math.min(Math.floor(sr * 0.015), Math.floor(frameCount * 0.1));
    const fadeOutSamples = Math.min(Math.floor(sr * 0.03), Math.floor(frameCount * 0.1));

    for (let ch = 0; ch < numCh; ch++) {
      const src = buffer.getChannelData(ch);
      const dst = out.getChannelData(ch);
      for (let i = 0; i < frameCount; i++) {
        let s = src[startSample + i];
        if (i < fadeInSamples) s *= i / fadeInSamples;
        if (i >= frameCount - fadeOutSamples) s *= (frameCount - 1 - i) / fadeOutSamples;
        dst[i] = s;
      }
    }
    return out;
  }

  function encodeWav16Bit(buffer) {
    const numCh = Math.min(2, buffer.numberOfChannels);
    const sr = buffer.sampleRate;
    const len = buffer.length;
    const dataSize = len * numCh * 2;
    const arrayBuf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(arrayBuf);

    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, numCh, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * numCh * 2, true);
    view.setUint16(32, numCh * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    const chData = [];
    for (let ch = 0; ch < numCh; ch++) chData.push(buffer.getChannelData(ch));

    let pos = 44;
    for (let i = 0; i < len; i++) {
      for (let ch = 0; ch < numCh; ch++) {
        let s = chData[ch][i];
        if (s > 1) s = 1;
        else if (s < -1) s = -1;
        view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
        pos += 2;
      }
    }
    return new Uint8Array(arrayBuf);
  }

  function applyPendingTrim(silent = false) {
    if (!audioBuffer || !hasPendingTrim()) return false;
    stopAudio();

    const start = Math.max(0, trimStart);
    const end = Math.min(audioBuffer.duration, trimEnd);
    if (end - start < 1.0) {
      if (!silent) showToast('O trecho selecionado precisa ter pelo menos 1 segundo.', 'error');
      return false;
    }

    const oldBpm = Math.max(40, Math.min(300, parseFloat(bpmInput.value) || 120));
    const oldOffSec = (parseFloat(offsetInput.value) || 0) / 1000;
    const beatSec = 60 / oldBpm;
    // Keep beat grid phase locked onto the exact same drum hits after cutting the intro
    const newOffSec = (((oldOffSec - start) % beatSec) + beatSec) % beatSec;
    const newOffMs = Math.round(newOffSec * 1000);

    const sliced = sliceAudioBuffer(audioBuffer, start, end);
    const newDur = sliced.duration;
    const wavBytes = encodeWav16Bit(sliced);

    const shiftedOnsets = (analysisResult.onsets || [])
      .filter((o) => o.time >= start - 0.02 && o.time <= end - 0.02)
      .map((o) => Object.assign({}, o, { time: Math.max(0, o.time - start) }));

    const shiftedSections = (analysisResult.sections || [])
      .map((s) => ({ time: s.time - start, name: s.name }))
      .filter((s) => s.time >= 0 && s.time < newDur);
    if (!shiftedSections.length || shiftedSections[0].time > 0.5) {
      shiftedSections.unshift({ time: 0, name: 'Intro' });
    }

    const newPreviewMs = Math.max(
      0,
      Math.min(Math.round(Math.max(0, newDur - 5) * 1000), (analysisResult.previewStartMs || 0) - Math.round(start * 1000))
    );

    audioBuffer = sliced;
    rawAudioBytes = wavBytes;
    audioExt = '.wav';
    analysisResult = {
      duration: newDur,
      bpm: oldBpm,
      offsetMs: newOffMs,
      onsets: shiftedOnsets,
      sections: shiftedSections,
      previewStartMs: newPreviewMs,
      waveform: computePeaksFromBuffer(sliced, 1000),
    };

    offsetInput.value = newOffMs;
    trimStart = 0;
    trimEnd = newDur;
    isTrimmed = true;
    pauseOffset = 0;
    timeDisplay.textContent = `00:00 / ${formatTime(newDur)}`;

    updateTrimUI();
    rebuildChartOnly();
    if (!silent) {
      showToast(`Corte aplicado! Nova duração: ${formatTimePrecise(newDur)} (exporta como song.wav).`, 'success', 4000);
    }
    return true;
  }

  function resetToOriginal() {
    if (!origAudioBuffer) return;
    stopAudio();
    audioBuffer = origAudioBuffer;
    rawAudioBytes = origRawAudioBytes;
    audioExt = origAudioExt;
    analysisResult = origAnalysis;
    bpmInput.value = origBpm;
    offsetInput.value = origOffsetMs;
    trimStart = 0;
    trimEnd = audioBuffer.duration;
    isTrimmed = false;
    pauseOffset = 0;
    timeDisplay.textContent = `00:00 / ${formatTime(audioBuffer.duration)}`;
    updateTrimUI();
    rebuildChartOnly();
    showToast('Música original restaurada!', 'info', 2500);
  }

  btnSetStart.addEventListener('click', () => {
    if (!audioBuffer) return;
    const t = getCurrentTime();
    trimStart = Math.max(0, Math.min(trimEnd - 1.0, t));
    updateTrimUI();
    drawWaveform();
  });

  btnSetEnd.addEventListener('click', () => {
    if (!audioBuffer) return;
    const t = getCurrentTime();
    trimEnd = Math.min(audioBuffer.duration, Math.max(trimStart + 1.0, t));
    updateTrimUI();
    drawWaveform();
  });

  btnApplyTrim.addEventListener('click', () => applyPendingTrim(false));
  btnResetTrim.addEventListener('click', resetToOriginal);

  // Interactive Waveform Scrubbing & Trim Handle Dragging
  let dragMode = null; // 'start' | 'end' | 'seek' | null

  function getPointerSec(e) {
    const rect = wfCanvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    return { sec: ratio * audioBuffer.duration, px: e.clientX - rect.left, width: rect.width };
  }

  function hitTestHandle(px, width) {
    const dur = audioBuffer.duration || 1;
    const sx = (trimStart / dur) * width;
    const ex = (trimEnd / dur) * width;
    const tol = 12;
    const dStart = Math.abs(px - sx);
    const dEnd = Math.abs(px - ex);
    if (dStart <= tol && dStart <= dEnd) return 'start';
    if (dEnd <= tol) return 'end';
    return null;
  }

  wfCanvas.addEventListener('mousemove', (e) => {
    if (!audioBuffer || dragMode) return;
    const { px, width } = getPointerSec(e);
    wfCanvas.style.cursor = hitTestHandle(px, width) ? 'ew-resize' : 'pointer';
  });

  wfCanvas.addEventListener('mousedown', (e) => {
    if (!audioBuffer) return;
    const { sec, px, width } = getPointerSec(e);
    const handle = hitTestHandle(px, width);
    if (handle) {
      dragMode = handle;
    } else {
      dragMode = 'seek';
      seekTo(sec);
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragMode || !audioBuffer) return;
    const { sec } = getPointerSec(e);
    if (dragMode === 'start') {
      trimStart = Math.max(0, Math.min(trimEnd - 1.0, sec));
      updateTrimUI();
      drawWaveform();
    } else if (dragMode === 'end') {
      trimEnd = Math.min(audioBuffer.duration, Math.max(trimStart + 1.0, sec));
      updateTrimUI();
      drawWaveform();
    } else if (dragMode === 'seek') {
      seekTo(sec);
    }
  });

  window.addEventListener('mouseup', () => { dragMode = null; });

  function playAudio() {
    if (!audioBuffer || isPlaying) return;
    if (audioCtx.state === 'suspended') audioCtx.resume();

    // Respect pending trim range during preview playback
    if (pauseOffset < trimStart || pauseOffset >= trimEnd - 0.08) {
      pauseOffset = trimStart;
    }

    sourceNode = audioCtx.createBufferSource();
    sourceNode.buffer = audioBuffer;
    sourceNode.connect(gainNode);
    sourceNode.onended = () => {
      if (isPlaying && getCurrentTime() >= audioBuffer.duration - 0.08) {
        stopAudio();
      }
    };

    lastAutoCheckTime = pauseOffset;
    startTime = audioCtx.currentTime - pauseOffset;
    sourceNode.start(0, pauseOffset);
    isPlaying = true;
    btnPlayPause.textContent = '⏸ Pause';
    renderLoop();
  }

  function pauseAudio() {
    if (!isPlaying) return;
    pauseOffset = getCurrentTime();
    if (sourceNode) {
      sourceNode.onended = null;
      try { sourceNode.stop(); } catch {}
      sourceNode.disconnect();
      sourceNode = null;
    }
    isPlaying = false;
    btnPlayPause.textContent = '▶ Play';
    cancelAnimationFrame(animFrameId);
  }

  function stopAudio() {
    pauseAudio();
    pauseOffset = 0;
    combo = 0;
    hitNoteSet.clear();
    updateComboHud();
    if (audioBuffer) {
      timeDisplay.textContent = `00:00 / ${formatTime(audioBuffer.duration)}`;
    }
    drawHighway();
    drawWaveform();
  }

  function renderLoop() {
    if (!isPlaying) return;
    const t = getCurrentTime();
    if (hasPendingTrim() && t >= trimEnd) {
      pauseAudio();
      pauseOffset = trimStart;
      timeDisplay.textContent = `${formatTime(pauseOffset)} / ${formatTime(audioBuffer.duration)}`;
      drawHighway();
      drawWaveform();
      return;
    }
    timeDisplay.textContent = `${formatTime(t)} / ${formatTime(audioBuffer.duration)}`;

    // Decay hit flares
    for (let i = 0; i < 5; i++) {
      flareTimers[i] = Math.max(0, flareTimers[i] - 0.085);
    }

    // Auto-hit visual flashes
    if (chartData && chkAutoPlay.checked) {
      const notes = chartData[currentDiff].notes;
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (n.time > lastAutoCheckTime && n.time <= t) {
          flareTimers[n.fret] = 1.0;
          hitNoteSet.add(i);
          combo++;
        }
      }
      updateComboHud();
    }
    lastAutoCheckTime = t;

    drawHighway();
    drawWaveform();
    animFrameId = requestAnimationFrame(renderLoop);
  }

  // Highway Renderer (with perspective grid, beat bars, sustains, Star Power, hit flares)
  function drawHighway() {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const topW = 190;
    const botW = 470;
    const topX = (w - topW) / 2;
    const botX = (w - botW) / 2;
    const hitY = h - 54;
    const lookAheadSec = 1.45;
    const meta = getMeta();
    const now = getCurrentTime();

    const project = (progress) => {
      // Gentle perspective curve so notes accelerate naturally toward the strike line
      const p = Math.max(0, Math.min(1.18, progress));
      const curved = Math.pow(Math.max(0, p), 1.42) * (p >= 0 ? 1 : -1);
      const y = curved * hitY;
      const yRatio = y / h;
      const left = topX + (botX - topX) * yRatio;
      const width = topW + (botW - topW) * yRatio;
      return { y, yRatio, left, width };
    };

    // Board background gradient
    const boardGrad = ctx.createLinearGradient(0, 0, 0, h);
    boardGrad.addColorStop(0, '#090c16');
    boardGrad.addColorStop(0.55, '#13192b');
    boardGrad.addColorStop(1, '#1a2238');
    ctx.fillStyle = boardGrad;
    ctx.beginPath();
    ctx.moveTo(topX, 0);
    ctx.lineTo(topX + topW, 0);
    ctx.lineTo(botX + botW, h);
    ctx.lineTo(botX, h);
    ctx.closePath();
    ctx.fill();

    // Side rails
    ctx.strokeStyle = 'rgba(0, 210, 211, 0.35)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(topX, 0);
    ctx.lineTo(botX, h);
    ctx.moveTo(topX + topW, 0);
    ctx.lineTo(botX + botW, h);
    ctx.stroke();

    // Lane dividers
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 1.2;
    for (let i = 1; i < 5; i++) {
      ctx.beginPath();
      ctx.moveTo(topX + (topW / 5) * i, 0);
      ctx.lineTo(botX + (botW / 5) * i, h);
      ctx.stroke();
    }

    // Scrolling Beat & Measure lines synced to BPM & Offset
    if (audioBuffer) {
      const beatSec = 60 / meta.bpm;
      const offSec = meta.offsetMs / 1000;
      const firstBeat = Math.max(0, Math.floor((now - offSec) / beatSec));
      const lastBeat = Math.ceil((now + lookAheadSec - offSec) / beatSec);

      for (let b = firstBeat; b <= lastBeat; b++) {
        const bTime = offSec + b * beatSec;
        const dt = bTime - now;
        if (dt < -0.05 || dt > lookAheadSec) continue;
        const pr = project(1 - dt / lookAheadSec);
        const isMeasure = b % 4 === 0;
        ctx.strokeStyle = isMeasure ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.08)';
        ctx.lineWidth = isMeasure ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(pr.left, pr.y);
        ctx.lineTo(pr.left + pr.width, pr.y);
        ctx.stroke();
      }
    }

    // Strike line bar
    const hitProj = project(1);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fillRect(hitProj.left, hitY - 4, hitProj.width, 8);

    // Receptor rings
    for (let i = 0; i < 5; i++) {
      const laneW = hitProj.width / 5;
      const cx = hitProj.left + laneW * (i + 0.5);
      const active = pressedFrets[i] || flareTimers[i] > 0.2;

      if (flareTimers[i] > 0.05) {
        const glowR = 26 + flareTimers[i] * 14;
        const gr = ctx.createRadialGradient(cx, hitY, 4, cx, hitY, glowR);
        gr.addColorStop(0, FRET_COLORS[i]);
        gr.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = flareTimers[i] * 0.75;
        ctx.fillStyle = gr;
        ctx.beginPath();
        ctx.arc(cx, hitY, glowR, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      ctx.beginPath();
      ctx.ellipse(cx, hitY, laneW * 0.34, 11, 0, 0, Math.PI * 2);
      ctx.fillStyle = active ? FRET_COLORS[i] : 'rgba(8, 11, 19, 0.85)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = active ? '#ffffff' : FRET_COLORS[i];
      ctx.stroke();
    }

    if (!chartData) return;

    const diff = chartData[currentDiff];
    const notes = diff ? diff.notes : [];
    const spList = diff ? diff.starPower : [];
    const tickToSec = (tk) => (tk / ChartGenerator.RESOLUTION) * (60 / meta.bpm) + meta.offsetMs / 1000;

    // Pass 1: Sustain tails
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (!n.sustain) continue;
      const startDt = n.time - now;
      const endSec = tickToSec(n.tick + n.sustain);
      const endDt = endSec - now;
      if (endDt < -0.1 || startDt > lookAheadSec) continue;

      const pStart = project(1 - Math.max(0, startDt) / lookAheadSec);
      const pEnd = project(1 - Math.min(lookAheadSec, endDt) / lookAheadSec);
      const x1 = pStart.left + (pStart.width / 5) * (n.fret + 0.5);
      const x2 = pEnd.left + (pEnd.width / 5) * (n.fret + 0.5);
      const isSp = isTickInStarPower(n.tick, spList);

      ctx.strokeStyle = isSp ? '#54e8ff' : FRET_COLORS[n.fret];
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = 7 + 7 * pStart.yRatio;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, pStart.y);
      ctx.lineTo(x2, pEnd.y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Pass 2: Gem notes (back to front)
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      const dt = n.time - now;
      if (dt < -0.1 || dt > lookAheadSec) continue;
      if (hitNoteSet.has(i) && dt < 0.02 && isPlaying) continue;

      const pr = project(1 - dt / lookAheadSec);
      const laneW = pr.width / 5;
      const x = pr.left + laneW * (n.fret + 0.5);
      const rx = laneW * 0.34;
      const ry = Math.max(4, 10.5 * pr.yRatio + 2.5);
      const isSp = isTickInStarPower(n.tick, spList);

      // Shadow
      ctx.beginPath();
      ctx.ellipse(x, pr.y + 3, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fill();

      // Main gem
      ctx.beginPath();
      ctx.ellipse(x, pr.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = isSp ? '#54e8ff' : FRET_COLORS[n.fret];
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, 2.5 * pr.yRatio);
      ctx.strokeStyle = isSp ? '#ffffff' : 'rgba(255,255,255,0.92)';
      ctx.stroke();

      // Inner cap
      ctx.beginPath();
      ctx.ellipse(x, pr.y - ry * 0.12, rx * 0.5, ry * 0.45, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fill();

      if (isSp) {
        // Subtle star glow ring
        ctx.beginPath();
        ctx.ellipse(x, pr.y, rx * 1.25, ry * 1.25, 0, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(84,232,255,0.45)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }

  // Waveform + Beat Grid Timeline
  function drawWaveform() {
    const w = wfCanvas.width;
    const h = wfCanvas.height;
    wfCtx.clearRect(0, 0, w, h);
    wfCtx.fillStyle = '#090c14';
    wfCtx.fillRect(0, 0, w, h);

    if (!analysisResult || !audioBuffer) return;

    const peaks = analysisResult.waveform;
    const dur = audioBuffer.duration;
    const now = getCurrentTime();
    const meta = getMeta();
    const midY = h / 2;

    // Beat grid lines
    const beatSec = 60 / meta.bpm;
    const offSec = meta.offsetMs / 1000;
    const totalBeats = Math.ceil((dur - offSec) / beatSec);
    // Thin out beats visually if song is very long
    const step = totalBeats > 160 ? 4 : totalBeats > 80 ? 2 : 1;
    for (let b = 0; b <= totalBeats; b += step) {
      const t = offSec + b * beatSec;
      if (t < 0 || t > dur) continue;
      const x = (t / dur) * w;
      const isMeasure = b % 4 === 0;
      wfCtx.strokeStyle = isMeasure ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.06)';
      wfCtx.beginPath();
      wfCtx.moveTo(x, 0);
      wfCtx.lineTo(x, h);
      wfCtx.stroke();
    }

    // Waveform bars
    const playX = (now / dur) * w;
    for (let i = 0; i < peaks.length; i++) {
      const x = (i / peaks.length) * w;
      const amp = Math.max(2, peaks[i] * (h * 0.44));
      wfCtx.fillStyle = x <= playX ? '#00d2d3' : 'rgba(124, 92, 255, 0.52)';
      wfCtx.fillRect(x, midY - amp, Math.max(1, w / peaks.length), amp * 2);
    }

    // Playhead
    wfCtx.strokeStyle = '#ffffff';
    wfCtx.lineWidth = 2;
    wfCtx.beginPath();
    wfCtx.moveTo(playX, 0);
    wfCtx.lineTo(playX, h);
    wfCtx.stroke();

    // Dimmed cut-out regions outside [trimStart, trimEnd]
    const sx = Math.max(0, Math.min(w, (trimStart / dur) * w));
    const ex = Math.max(0, Math.min(w, (trimEnd / dur) * w));

    if (sx > 1) {
      wfCtx.fillStyle = 'rgba(5, 7, 12, 0.76)';
      wfCtx.fillRect(0, 0, sx, h);
      wfCtx.strokeStyle = 'rgba(46, 204, 113, 0.22)';
      wfCtx.lineWidth = 1;
      for (let gx = -h; gx < sx; gx += 10) {
        wfCtx.beginPath();
        wfCtx.moveTo(gx, h);
        wfCtx.lineTo(gx + h, 0);
        wfCtx.stroke();
      }
    }
    if (ex < w - 1) {
      wfCtx.fillStyle = 'rgba(5, 7, 12, 0.76)';
      wfCtx.fillRect(ex, 0, w - ex, h);
      wfCtx.strokeStyle = 'rgba(255, 71, 87, 0.22)';
      wfCtx.lineWidth = 1;
      for (let gx = ex - h; gx < w; gx += 10) {
        wfCtx.beginPath();
        wfCtx.moveTo(gx, h);
        wfCtx.lineTo(gx + h, 0);
        wfCtx.stroke();
      }
    }

    // Draggable Left Handle (green)
    wfCtx.fillStyle = '#2ecc71';
    wfCtx.fillRect(Math.max(0, sx - 2), 0, 4, h);
    wfCtx.beginPath();
    wfCtx.roundRect(Math.min(w - 14, Math.max(0, sx - 1)), 2, 12, 16, 4);
    wfCtx.fill();
    wfCtx.fillStyle = '#071c10';
    wfCtx.fillRect(Math.min(w - 9, Math.max(4, sx + 4)), 6, 2, 8);

    // Draggable Right Handle (red)
    wfCtx.fillStyle = '#ff4757';
    wfCtx.fillRect(Math.min(w - 4, ex - 2), 0, 4, h);
    wfCtx.beginPath();
    wfCtx.roundRect(Math.max(0, Math.min(w - 12, ex - 11)), 2, 12, 16, 4);
    wfCtx.fill();
    wfCtx.fillStyle = '#260609';
    wfCtx.fillRect(Math.max(4, Math.min(w - 7, ex - 6)), 6, 2, 8);
  }

  // Export Helpers
  function downloadTextFile(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function bytesToBase64(bytes) {
    const chunk = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  btnExportChart.addEventListener('click', () => {
    if (!chartData) return;
    if (hasPendingTrim()) applyPendingTrim(true);
    const text = ChartGenerator.buildChartFile(chartData, getMeta(), analysisResult.sections);
    downloadTextFile('notes.chart', text);
    showToast('notes.chart baixado!', 'success', 2000);
  });

  btnExportIni.addEventListener('click', () => {
    if (!chartData || !audioBuffer) return;
    if (hasPendingTrim()) applyPendingTrim(true);
    const text = ChartGenerator.buildSongIni(chartData, getMeta(), audioBuffer.duration);
    downloadTextFile('song.ini', text);
    showToast('song.ini baixado!', 'success', 2000);
  });

  btnSaveFolder.addEventListener('click', async () => {
    if (!chartData || !audioBuffer) return;
    if (hasPendingTrim()) {
      applyPendingTrim(true);
    }
    const meta = getMeta();
    const chartText = ChartGenerator.buildChartFile(chartData, meta, analysisResult.sections);
    const iniText = ChartGenerator.buildSongIni(chartData, meta, audioBuffer.duration);
    const folderName = `${meta.artist} - ${meta.name}`;

    if (!isDesktopHost) {
      downloadTextFile('notes.chart', chartText);
      downloadTextFile('song.ini', iniText);
      showToast('Baixei notes.chart e song.ini! Coloque junto com o áudio renomeado para ' + meta.audioFilename, 'info', 4500);
      return;
    }

    btnSaveFolder.disabled = true;
    const oldText = btnSaveFolder.innerHTML;
    btnSaveFolder.innerHTML = '<span>⏳ Salvando...</span>';

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 45000);

      // Step 1: Write notes.chart & song.ini (fast tiny JSON)
      const prepRes = await fetch('/api/save-prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          folderName,
          chartText,
          iniText,
          audioFilename: meta.audioFilename,
        }),
      });
      const prepData = await prepRes.json();
      if (!prepRes.ok || !prepData.ok) {
        throw new Error(prepData.error || 'Erro ao criar pasta.');
      }

      // Step 2: Stream raw audio bytes directly (zero base64 overhead — super fast for trimmed WAVs!)
      if (rawAudioBytes && rawAudioBytes.byteLength > 0) {
        const audioRes = await fetch('/api/save-audio', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Save-Id': prepData.id,
          },
          signal: controller.signal,
          body: rawAudioBytes,
        });
        const audioData = await audioRes.json();
        if (!audioRes.ok || !audioData.ok) {
          throw new Error(audioData.error || 'Erro ao gravar áudio.');
        }
      }

      clearTimeout(timeoutId);
      showToast(`Pasta salva! ${prepData.path}`, 'success', 6000);
    } catch (err) {
      const msg = err.name === 'AbortError'
        ? 'Demorou demais para salvar. Tente novamente.'
        : (err.message || 'Erro ao salvar pasta.');
      showToast(msg, 'error', 5000);
    } finally {
      btnSaveFolder.innerHTML = oldText;
      btnSaveFolder.disabled = false;
    }
  });

  // Boot
  initDesktopHost();
  drawHighway();
  drawWaveform();
})();
