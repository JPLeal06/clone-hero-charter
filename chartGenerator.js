/**
 * ChartGenerator: Converts analyzed audio features into a valid, musical
 * Clone Hero notes.chart (with sustains, chords, Star Power, sections)
 * and song.ini.
 */
const ChartGenerator = (() => {
  const RESOLUTION = 192;

  function timeToTick(timeSec, bpm, offsetMs, quantizeDiv = 4) {
    const adjustedSec = timeSec - offsetMs / 1000;
    if (adjustedSec < 0) return -1;
    const rawTicks = (adjustedSec * bpm / 60) * RESOLUTION;
    const step = Math.round(RESOLUTION / quantizeDiv);
    return Math.round(rawTicks / step) * step;
  }

  function tickToTime(tick, bpm, offsetMs) {
    return (tick / RESOLUTION) * (60 / bpm) + offsetMs / 1000;
  }

  function secToTicks(sec, bpm, quantizeDiv = 4) {
    const raw = (sec * bpm / 60) * RESOLUTION;
    const step = Math.round(RESOLUTION / quantizeDiv);
    return Math.round(raw / step) * step;
  }

  function escapeChartString(str) {
    return String(str || '').replace(/["\\]/g, '').trim();
  }

  /**
   * Calibrates pitch centroid quantiles so all frets are used musically
   * regardless of the song's genre or EQ profile.
   */
  function computeCentroidEdges(onsets, maxFret) {
    const values = onsets.map((o) => o.centroid).sort((a, b) => a - b);
    const buckets = maxFret + 1;
    const edges = [];
    if (!values.length) {
      for (let i = 1; i < buckets; i++) edges.push(7.5 + i * 0.6);
      return edges;
    }
    for (let i = 1; i < buckets; i++) {
      const idx = Math.floor((values.length - 1) * (i / buckets));
      edges.push(values[idx]);
    }
    return edges;
  }

  function mapOnsetToFret(onset, edges, maxFret, lastFret, lastCentroid, tickGap) {
    let target = 0;
    while (target < edges.length && onset.centroid > edges[target]) {
      target++;
    }

    // Encourage smooth melodic movement on fast passages (avoid erratic G<->O leaps)
    if (lastFret >= 0 && tickGap <= 96) {
      const dc = onset.centroid - lastCentroid;
      if (Math.abs(target - lastFret) >= 3) {
        target = lastFret + (dc >= 0 ? 2 : -2);
      } else if (target === lastFret && Math.abs(dc) > 0.22) {
        target = lastFret + (dc > 0 ? 1 : -1);
      }
    } else if (lastFret >= 0 && Math.abs(target - lastFret) === 4 && tickGap <= 192) {
      target = target > lastFret ? lastFret + 3 : lastFret - 3;
    }

    return Math.max(0, Math.min(maxFret, target));
  }

  function pickChordPartner(fret, maxFret, strong) {
    // Classic Guitar Hero / Clone Hero comfortable two-note chords
    if (maxFret >= 4 && strong) {
      const powerPairs = [
        [0, 2],
        [1, 3],
        [2, 4],
        [3, 1],
        [4, 2],
      ];
      return powerPairs[fret][1];
    }
    if (fret + 1 <= maxFret) return fret + 1;
    return Math.max(0, fret - 1);
  }

  function generateDifficulty(onsets, bpm, offsetMs, config) {
    const { maxFret, quantizeDiv, minTickGap, allowChords, chordPercentile, allowSustains } = config;
    const edges = computeCentroidEdges(onsets, maxFret);

    const strengths = onsets.map((o) => o.strength).sort((a, b) => a - b);
    const chordThresh = strengths.length
      ? strengths[Math.floor(strengths.length * chordPercentile)]
      : 999;
    const powerChordThresh = strengths.length
      ? strengths[Math.floor(strengths.length * Math.min(0.95, chordPercentile + 0.1))]
      : 999;

    const rawEvents = [];
    let lastTick = -minTickGap;
    let lastFret = -1;
    let lastCentroid = 0;

    for (const onset of onsets) {
      const tick = timeToTick(onset.time, bpm, offsetMs, quantizeDiv);
      if (tick < 0 || tick - lastTick < minTickGap) continue;

      const tickGap = lastFret >= 0 ? tick - lastTick : 999;
      const fret = mapOnsetToFret(onset, edges, maxFret, lastFret, lastCentroid, tickGap);
      const time = tickToTime(tick, bpm, offsetMs);
      let sustain = allowSustains ? secToTicks(onset.sustainSec, bpm, quantizeDiv) : 0;
      if (sustain < 96) sustain = 0;

      const event = { tick, time, frets: [fret], sustain };

      if (allowChords && maxFret >= 2 && onset.strength >= chordThresh && tickGap >= 96) {
        const partner = pickChordPartner(fret, maxFret, onset.strength >= powerChordThresh);
        if (partner !== fret) {
          event.frets.push(partner);
          event.frets.sort((a, b) => a - b);
        }
      }

      rawEvents.push(event);
      lastTick = tick;
      lastFret = fret;
      lastCentroid = onset.centroid;
    }

    // Clamp sustains so they always end at least 48 ticks before the next note
    for (let i = 0; i < rawEvents.length; i++) {
      if (rawEvents[i].sustain > 0) {
        const maxLen = i + 1 < rawEvents.length
          ? rawEvents[i + 1].tick - rawEvents[i].tick - 48
          : rawEvents[i].sustain;
        rawEvents[i].sustain = maxLen >= 96 ? Math.min(rawEvents[i].sustain, maxLen) : 0;
      }
    }

    // Flatten into individual note entries sorted by tick then fret
    const notes = [];
    for (const ev of rawEvents) {
      for (const fret of ev.frets) {
        notes.push({
          tick: ev.tick,
          fret,
          sustain: ev.sustain,
          time: ev.time,
          isChord: ev.frets.length > 1,
        });
      }
    }

    // Generate balanced Star Power phrases (S 2 <length>) roughly every 8-12 measures
    const starPower = [];
    if (rawEvents.length >= 16) {
      const targetGapTicks = RESOLUTION * 32; // ~8 measures of 4/4
      let nextAllowedTick = RESOLUTION * 8; // start after 2 measures
      let i = 0;
      while (i < rawEvents.length) {
        const ev = rawEvents[i];
        if (ev.tick >= nextAllowedTick) {
          // Pick a phrase spanning ~2 measures (minimum 3 notes)
          const startTick = ev.tick;
          const phraseEndTarget = startTick + RESOLUTION * 6;
          let j = i;
          while (j + 1 < rawEvents.length && rawEvents[j + 1].tick <= phraseEndTarget) {
            j++;
          }
          if (j - i >= 2) {
            const lastNoteTick = rawEvents[j].tick;
            const len = Math.max(RESOLUTION, lastNoteTick - startTick + 48);
            starPower.push({ tick: startTick, length: len });
            nextAllowedTick = startTick + targetGapTicks;
            i = j + 1;
            continue;
          }
        }
        i++;
      }
    }

    return { notes, starPower, eventCount: rawEvents.length };
  }

  function generateChartData(onsets, meta) {
    const { bpm, offsetMs } = meta;
    return {
      ExpertSingle: generateDifficulty(onsets, bpm, offsetMs, {
        maxFret: 4,
        quantizeDiv: 4, // 16th notes
        minTickGap: 48,
        allowChords: true,
        chordPercentile: 0.78,
        allowSustains: true,
      }),
      HardSingle: generateDifficulty(onsets, bpm, offsetMs, {
        maxFret: 4,
        quantizeDiv: 2, // 8th notes
        minTickGap: 96,
        allowChords: true,
        chordPercentile: 0.85,
        allowSustains: true,
      }),
      MediumSingle: generateDifficulty(onsets, bpm, offsetMs, {
        maxFret: 3,
        quantizeDiv: 2,
        minTickGap: 144,
        allowChords: false,
        chordPercentile: 1.0,
        allowSustains: true,
      }),
      EasySingle: generateDifficulty(onsets, bpm, offsetMs, {
        maxFret: 2,
        quantizeDiv: 1, // quarter notes
        minTickGap: 192,
        allowChords: false,
        chordPercentile: 1.0,
        allowSustains: false,
      }),
    };
  }

  function estimateDifficultyRating(chartData, durationSec) {
    if (!durationSec || durationSec <= 0) return 2;
    const expertNotes = chartData.ExpertSingle ? chartData.ExpertSingle.eventCount : 0;
    const nps = expertNotes / durationSec;
    if (nps < 1.2) return 0;
    if (nps < 2.2) return 1;
    if (nps < 3.4) return 2;
    if (nps < 4.8) return 3;
    if (nps < 6.4) return 4;
    if (nps < 8.0) return 5;
    return 6;
  }

  function buildChartFile(chartData, meta, sections = []) {
    const name = escapeChartString(meta.name) || 'Minha Musica';
    const artist = escapeChartString(meta.artist) || 'Desconhecido';
    const charter = escapeChartString(meta.charter) || 'Clone Hero Charter';
    const bpmMilli = Math.round((meta.bpm || 120) * 1000);
    const offsetSec = ((meta.offsetMs || 0) / 1000).toFixed(3);
    const audioFilename = meta.audioFilename || 'song.mp3';

    const lines = [
      '[Song]',
      '{',
      `  Name = "${name}"`,
      `  Artist = "${artist}"`,
      `  Charter = "${charter}"`,
      `  Offset = ${offsetSec}`,
      `  Resolution = ${RESOLUTION}`,
      '  Player2 = bass',
      `  Difficulty = ${estimateDifficultyRating(chartData, meta.durationSec)}`,
      `  PreviewStart = ${((meta.previewStartMs || 0) / 1000).toFixed(3)}`,
      '  PreviewEnd = 0',
      `  Genre = "${escapeChartString(meta.genre || 'Rock').toLowerCase()}"`,
      '  MediaType = "cd"',
      `  MusicStream = "${audioFilename}"`,
      '}',
      '[SyncTrack]',
      '{',
      '  0 = TS 4',
      `  0 = B ${bpmMilli}`,
      '}',
      '[Events]',
      '{',
    ];

    // Add song sections sorted by tick
    const usedTicks = new Set();
    for (const sec of sections) {
      const t = Math.max(0, timeToTick(sec.time, meta.bpm || 120, meta.offsetMs || 0, 1));
      if (usedTicks.has(t)) continue;
      usedTicks.add(t);
      lines.push(`  ${t} = E "section ${escapeChartString(sec.name)}"`);
    }
    lines.push('}');

    const order = ['ExpertSingle', 'HardSingle', 'MediumSingle', 'EasySingle'];
    for (const section of order) {
      const diff = chartData[section];
      if (!diff) continue;
      lines.push(`[${section}]`);
      lines.push('{');

      // Merge notes and star power events sorted by tick
      const entries = [];
      for (const n of diff.notes) {
        entries.push({ tick: n.tick, sort: 1, sub: n.fret, text: `  ${n.tick} = N ${n.fret} ${n.sustain}` });
      }
      for (const sp of diff.starPower) {
        entries.push({ tick: sp.tick, sort: 2, sub: 0, text: `  ${sp.tick} = S 2 ${sp.length}` });
      }
      entries.sort((a, b) => a.tick - b.tick || a.sort - b.sort || a.sub - b.sub);

      for (const e of entries) lines.push(e.text);
      lines.push('}');
    }

    return lines.join('\n') + '\n';
  }

  function buildSongIni(chartData, meta, durationSec) {
    const name = escapeChartString(meta.name) || 'Minha Musica';
    const artist = escapeChartString(meta.artist) || 'Desconhecido';
    const charter = escapeChartString(meta.charter) || 'Clone Hero Charter';
    const genre = escapeChartString(meta.genre) || 'Rock';
    const songLengthMs = Math.round((durationSec || 0) * 1000);
    const diffRating = estimateDifficultyRating(chartData, durationSec);
    const previewMs = Math.round(meta.previewStartMs || 0);

    return [
      '[song]',
      `name = ${name}`,
      `artist = ${artist}`,
      'album = ',
      `genre = ${genre}`,
      `year = ${new Date().getFullYear()}`,
      `charter = ${charter}`,
      `song_length = ${songLengthMs}`,
      `diff_guitar = ${diffRating}`,
      `preview_start_time = ${previewMs}`,
      'delay = 0',
      'icon = ',
      'loading_phrase = Gerado com Clone Hero Charter',
      '',
    ].join('\n');
  }

  return { RESOLUTION, generateChartData, buildChartFile, buildSongIni, estimateDifficultyRating };
})();
