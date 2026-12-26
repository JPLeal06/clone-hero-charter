/**
 * AudioAnalyzer: Real FFT-based spectral flux onset detection,
 * harmonic-weighted BPM estimation, automatic beat-phase offset alignment,
 * sustain duration measurement, section detection, and waveform peaks.
 */
const AudioAnalyzer = (() => {
  const FFT_SIZE = 1024;
  const HOP_SIZE = 512;

  function getMonoData(audioBuffer) {
    const numChannels = audioBuffer.numberOfChannels;
    const length = audioBuffer.length;
    const mono = new Float32Array(length);
    for (let ch = 0; ch < numChannels; ch++) {
      const channelData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += channelData[i] / numChannels;
      }
    }
    return mono;
  }

  // Precompute Hann window and bit-reversal table for radix-2 FFT
  const hannWindow = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }

  const bitRev = new Uint16Array(FFT_SIZE);
  const logN = Math.round(Math.log2(FFT_SIZE));
  for (let i = 0; i < FFT_SIZE; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < logN; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = r;
  }

  // Precompute twiddle factors
  const cosTable = new Float32Array(FFT_SIZE / 2);
  const sinTable = new Float32Array(FFT_SIZE / 2);
  for (let i = 0; i < FFT_SIZE / 2; i++) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  function fftMagnitude(frame, real, imag, mag) {
    for (let i = 0; i < FFT_SIZE; i++) {
      real[bitRev[i]] = frame[i] * hannWindow[i];
      imag[bitRev[i]] = 0;
    }

    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
      const half = size >> 1;
      const step = FFT_SIZE / size;
      for (let i = 0; i < FFT_SIZE; i += size) {
        for (let j = 0; j < half; j++) {
          const tw = j * step;
          const wr = cosTable[tw];
          const wi = sinTable[tw];
          const even = i + j;
          const odd = even + half;
          const tr = wr * real[odd] - wi * imag[odd];
          const ti = wr * imag[odd] + wi * real[odd];
          real[odd] = real[even] - tr;
          imag[odd] = imag[even] - ti;
          real[even] += tr;
          imag[even] += ti;
        }
      }
    }

    const halfN = FFT_SIZE >> 1;
    for (let i = 0; i < halfN; i++) {
      mag[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]);
    }
  }

  function extractFeatures(mono, sampleRate) {
    const numFrames = Math.max(0, Math.floor((mono.length - FFT_SIZE) / HOP_SIZE));
    const frameRate = sampleRate / HOP_SIZE;
    const binHz = sampleRate / FFT_SIZE;
    const halfN = FFT_SIZE >> 1;

    // Bin ranges
    const binOf = (hz) => Math.max(1, Math.min(halfN - 1, Math.round(hz / binHz)));
    const bKickLo = binOf(40);
    const bKickHi = binOf(140);
    const bLowLo = binOf(140);
    const bLowHi = binOf(450);
    const bMidLo = binOf(450);
    const bMidHi = binOf(1800);
    const bHighLo = binOf(1800);
    const bHighHi = binOf(6000);
    const bMelodyLo = binOf(110);
    const bMelodyHi = binOf(4200);

    const onsetFlux = new Float32Array(numFrames);
    const beatFlux = new Float32Array(numFrames);
    const energy = new Float32Array(numFrames);
    const melodyEnergy = new Float32Array(numFrames);
    const centroid = new Float32Array(numFrames);
    const lowFlux = new Float32Array(numFrames);
    const midFlux = new Float32Array(numFrames);
    const highFlux = new Float32Array(numFrames);

    const frame = new Float32Array(FFT_SIZE);
    const real = new Float32Array(FFT_SIZE);
    const imag = new Float32Array(FFT_SIZE);
    const mag = new Float32Array(halfN);
    const prevLogMag = new Float32Array(halfN);

    for (let f = 0; f < numFrames; f++) {
      const start = f * HOP_SIZE;
      let sumSq = 0;
      for (let i = 0; i < FFT_SIZE; i++) {
        const s = mono[start + i];
        frame[i] = s;
        sumSq += s * s;
      }
      energy[f] = Math.sqrt(sumSq / FFT_SIZE);

      fftMagnitude(frame, real, imag, mag);

      let kickSum = 0;
      let lowSum = 0;
      let midSum = 0;
      let highSum = 0;
      let melEnergySum = 0;
      let weightedFreqSum = 0;
      let magWeightSum = 0;

      for (let b = 1; b < halfN; b++) {
        // Log-compress magnitude for perceptually relevant onset flux
        const logM = Math.log1p(12 * mag[b]);
        const diff = f > 0 ? Math.max(0, logM - prevLogMag[b]) : 0;
        prevLogMag[b] = logM;

        if (b >= bKickLo && b < bKickHi) kickSum += diff;
        if (b >= bLowLo && b < bLowHi) lowSum += diff;
        if (b >= bMidLo && b < bMidHi) midSum += diff;
        if (b >= bHighLo && b < bHighHi) highSum += diff;

        if (b >= bMelodyLo && b <= bMelodyHi) {
          const w = mag[b];
          melEnergySum += w * w;
          weightedFreqSum += Math.log2(b * binHz) * w;
          magWeightSum += w;
        }
      }

      const nKick = kickSum / Math.max(1, bKickHi - bKickLo);
      const nLow = lowSum / Math.max(1, bLowHi - bLowLo);
      const nMid = midSum / Math.max(1, bMidHi - bMidLo);
      const nHigh = highSum / Math.max(1, bHighHi - bHighLo);

      lowFlux[f] = nLow;
      midFlux[f] = nMid;
      highFlux[f] = nHigh;

      // Beat flux emphasizes kick + low + sharp snare/mid attacks
      beatFlux[f] = nKick * 1.45 + nLow * 1.0 + nMid * 0.75 + nHigh * 0.35;
      // Onset flux emphasizes guitar/vocal/lead/snare melodic attacks
      onsetFlux[f] = nKick * 0.55 + nLow * 1.1 + nMid * 1.55 + nHigh * 0.9;

      melodyEnergy[f] = Math.sqrt(melEnergySum / Math.max(1, bMelodyHi - bMelodyLo));
      centroid[f] = magWeightSum > 1e-6 ? weightedFreqSum / magWeightSum : 8.5;
    }

    const smooth = (arr) => {
      const out = new Float32Array(arr.length);
      for (let i = 1; i < arr.length - 1; i++) {
        out[i] = arr[i - 1] * 0.2 + arr[i] * 0.6 + arr[i + 1] * 0.2;
      }
      return out;
    };

    return {
      frameRate,
      numFrames,
      energy,
      melodyEnergy,
      centroid,
      beatFlux: smooth(beatFlux),
      onsetFlux: smooth(onsetFlux),
      lowFlux,
      midFlux,
      highFlux,
    };
  }

  function estimateBpm(beatFlux, frameRate) {
    const minBpm = 70;
    const maxBpm = 190;
    const minLag = Math.floor((60 / maxBpm) * frameRate);
    const maxLag = Math.ceil((60 / minBpm) * frameRate);

    const totalFrames = beatFlux.length;
    const maxLen = Math.min(totalFrames, Math.floor(frameRate * 120));
    const startOffset = totalFrames > frameRate * 25 ? Math.floor(frameRate * 10) : 0;
    const endFrame = Math.min(totalFrames, startOffset + maxLen);
    const len = endFrame - startOffset;

    if (len < maxLag * 2) return 120;

    let mean = 0;
    for (let i = startOffset; i < endFrame; i++) mean += beatFlux[i];
    mean /= len;

    const acf = (lag) => {
      if (lag <= 0 || lag >= len) return 0;
      let sum = 0;
      const count = len - lag;
      for (let i = 0; i < count; i++) {
        sum += (beatFlux[startOffset + i] - mean) * (beatFlux[startOffset + i + lag] - mean);
      }
      return Math.max(0, sum / count);
    };

    const maxRawLag = Math.min(len - 1, maxLag * 2 + 2);
    const rawScores = new Float32Array(maxRawLag + 1);
    for (let lag = minLag; lag <= maxRawLag; lag++) {
      rawScores[lag] = acf(lag);
    }

    const scores = new Float32Array(maxLag + 2);
    let bestLag = minLag;
    let bestScore = -1;

    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpm = (60 * frameRate) / lag;
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 122) / 0.55, 2));
      const h1 = rawScores[lag];
      const h2 = lag * 2 <= maxRawLag ? rawScores[lag * 2] : 0;
      const hHalf = Math.round(lag / 2) >= minLag ? rawScores[Math.round(lag / 2)] : 0;
      const combined = (h1 * 1.0 + h2 * 0.55 + hHalf * 0.3) * (0.65 + 0.35 * prior);
      scores[lag] = combined;
      if (combined > bestScore) {
        bestScore = combined;
        bestLag = lag;
      }
    }

    let refinedLag = bestLag;
    if (bestLag > minLag && bestLag < maxLag) {
      const sL = scores[bestLag - 1];
      const sC = scores[bestLag];
      const sR = scores[bestLag + 1];
      const denom = sL - 2 * sC + sR;
      if (Math.abs(denom) > 1e-8) {
        const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (sL - sR)) / denom));
        refinedLag = bestLag + delta;
      }
    }

    let bpm = (60 * frameRate) / refinedLag;
    while (bpm < 78) bpm *= 2;
    while (bpm > 182) bpm /= 2;

    const roundedInt = Math.round(bpm);
    if (Math.abs(bpm - roundedInt) < 0.35) {
      bpm = roundedInt;
    } else {
      bpm = Math.round(bpm * 10) / 10;
    }

    return bpm;
  }

  function estimateOffsetMs(beatFlux, frameRate, bpm) {
    const beatPeriodSec = 60 / bpm;
    const stepMs = 5;
    const numSteps = Math.floor((beatPeriodSec * 1000) / stepMs);
    const maxSec = Math.min(beatFlux.length / frameRate, 90);

    let bestOffsetMs = 0;
    let bestScore = -1;

    for (let s = 0; s < numSteps; s++) {
      const offSec = (s * stepMs) / 1000;
      let score = 0;
      let count = 0;
      for (let t = offSec; t < maxSec; t += beatPeriodSec) {
        const idx = Math.round(t * frameRate);
        if (idx >= 1 && idx < beatFlux.length - 1) {
          score += beatFlux[idx] * 0.6 + beatFlux[idx - 1] * 0.2 + beatFlux[idx + 1] * 0.2;
          count++;
        }
      }
      const avg = count > 0 ? score / count : 0;
      if (avg > bestScore) {
        bestScore = avg;
        bestOffsetMs = s * stepMs;
      }
    }

    return Math.round(bestOffsetMs);
  }

  function detectOnsets(features, sensitivity = 1.35) {
    const { onsetFlux, beatFlux, centroid, energy, melodyEnergy, lowFlux, midFlux, highFlux, frameRate } = features;
    const n = onsetFlux.length;
    const winRadius = Math.floor(frameRate * 0.28);
    const minGapFrames = Math.max(3, Math.floor(frameRate * 0.085));

    const energySorted = Array.from(energy).sort((a, b) => a - b);
    const noiseFloor = energySorted[Math.floor(energySorted.length * 0.2)] || 0.01;
    const minEnergy = Math.max(0.012, noiseFloor * 0.75);

    const k = Math.max(0.18, 2.35 - sensitivity * 0.92);

    const onsets = [];
    let lastIdx = -minGapFrames;

    const pref = new Float64Array(n + 1);
    const prefSq = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const v = onsetFlux[i];
      pref[i + 1] = pref[i] + v;
      prefSq[i + 1] = prefSq[i] + v * v;
    }

    const fluxSorted = Array.from(onsetFlux).sort((a, b) => a - b);
    const globalMedFlux = fluxSorted[Math.floor(fluxSorted.length * 0.55)] || 0.02;

    for (let i = 2; i < n - 2; i++) {
      const val = onsetFlux[i];
      if (val <= onsetFlux[i - 1] || val < onsetFlux[i + 1]) continue;
      if (i - lastIdx < minGapFrames) {
        if (onsets.length && val > onsets[onsets.length - 1].rawFlux * 1.35) {
          onsets.pop();
        } else {
          continue;
        }
      }

      if (energy[i] < minEnergy) continue;

      const lo = Math.max(0, i - winRadius);
      const hi = Math.min(n - 1, i + winRadius);
      const count = hi - lo + 1;
      const mean = (pref[hi + 1] - pref[lo]) / count;
      const variance = Math.max(0, (prefSq[hi + 1] - prefSq[lo]) / count - mean * mean);
      const std = Math.sqrt(variance);

      const threshold = mean + std * k + globalMedFlux * 0.25;
      if (val > threshold) {
        const cStart = Math.min(n - 1, i + 1);
        const cEnd = Math.min(n - 1, i + 4);
        let cSum = 0;
        let cCnt = 0;
        for (let c = cStart; c <= cEnd; c++) {
          cSum += centroid[c];
          cCnt++;
        }
        const pitchCentroid = cCnt ? cSum / cCnt : centroid[i];

        onsets.push({
          frame: i,
          time: i / frameRate,
          rawFlux: val,
          strength: val / Math.max(1e-4, mean + globalMedFlux * 0.3),
          beatStrength: beatFlux[i],
          energy: energy[i],
          melodyEnergy: melodyEnergy[i],
          centroid: pitchCentroid,
          lowFlux: lowFlux[i],
          midFlux: midFlux[i],
          highFlux: highFlux[i],
          sustainSec: 0,
        });
        lastIdx = i;
      }
    }

    const maxSustainFrames = Math.floor(frameRate * 2.2);
    for (let o = 0; o < onsets.length; o++) {
      const cur = onsets[o];
      const nextFrame = o + 1 < onsets.length ? onsets[o + 1].frame - 2 : n - 1;
      const limitFrame = Math.min(nextFrame, cur.frame + maxSustainFrames);
      const peakMel = Math.max(
        cur.melodyEnergy,
        melodyEnergy[Math.min(n - 1, cur.frame + 1)],
        melodyEnergy[Math.min(n - 1, cur.frame + 2)]
      );
      const sustainThresh = peakMel * 0.48;

      let endFrame = cur.frame;
      if (peakMel > 0.02) {
        for (let f = cur.frame + 2; f < limitFrame; f++) {
          if (melodyEnergy[f] >= sustainThresh) {
            endFrame = f;
          } else {
            break;
          }
        }
      }
      const durSec = (endFrame - cur.frame) / frameRate;
      cur.sustainSec = durSec >= 0.32 ? durSec : 0;
    }

    return onsets;
  }

  function detectSections(energy, frameRate, duration) {
    const segSec = Math.max(12, Math.min(24, duration / 8));
    const segFrames = Math.max(1, Math.floor(segSec * frameRate));
    const segEnergies = [];

    for (let f = 0; f < energy.length; f += segFrames) {
      const end = Math.min(energy.length, f + segFrames);
      let sum = 0;
      for (let i = f; i < end; i++) sum += energy[i];
      segEnergies.push({
        time: f / frameRate,
        avg: sum / Math.max(1, end - f),
      });
    }

    if (!segEnergies.length) {
      return { sections: [{ time: 0, name: 'Intro' }], previewStartMs: 0 };
    }

    const maxAvg = Math.max(...segEnergies.map((s) => s.avg)) || 1;
    const sections = [];
    let verseCount = 1;
    let chorusCount = 1;
    let bestChorusIdx = 0;
    let bestChorusVal = -1;

    for (let i = 0; i < segEnergies.length; i++) {
      const ratio = segEnergies[i].avg / maxAvg;
      let name = 'Section';
      if (i === 0) {
        name = 'Intro';
      } else if (i === segEnergies.length - 1 && duration > 45) {
        name = 'Outro';
      } else if (ratio >= 0.78) {
        name = `Chorus ${chorusCount++}`;
        if (i >= 1 && segEnergies[i].avg > bestChorusVal) {
          bestChorusVal = segEnergies[i].avg;
          bestChorusIdx = i;
        }
      } else if (ratio >= 0.52) {
        name = `Verse ${verseCount++}`;
      } else {
        name = 'Bridge';
      }
      sections.push({ time: segEnergies[i].time, name });
    }

    if (bestChorusVal < 0) {
      for (let i = 0; i < Math.max(1, segEnergies.length - 1); i++) {
        if (segEnergies[i].avg > bestChorusVal) {
          bestChorusVal = segEnergies[i].avg;
          bestChorusIdx = i;
        }
      }
    }

    return {
      sections,
      previewStartMs: Math.round(segEnergies[bestChorusIdx].time * 1000),
    };
  }

  function buildWaveformPeaks(mono, targetBuckets = 1000) {
    const peaks = new Float32Array(targetBuckets);
    const step = Math.max(1, Math.floor(mono.length / targetBuckets));
    let globalMax = 0.001;

    for (let b = 0; b < targetBuckets; b++) {
      const start = b * step;
      const end = Math.min(mono.length, start + step);
      let maxVal = 0;
      for (let i = start; i < end; i += 2) {
        const v = Math.abs(mono[i]);
        if (v > maxVal) maxVal = v;
      }
      peaks[b] = maxVal;
      if (maxVal > globalMax) globalMax = maxVal;
    }

    for (let b = 0; b < targetBuckets; b++) {
      peaks[b] /= globalMax;
    }
    return peaks;
  }

  function analyze(audioBuffer, sensitivity = 1.35) {
    const mono = getMonoData(audioBuffer);
    const features = extractFeatures(mono, audioBuffer.sampleRate);
    const bpm = estimateBpm(features.beatFlux, features.frameRate);
    const offsetMs = estimateOffsetMs(features.beatFlux, features.frameRate, bpm);
    const onsets = detectOnsets(features, sensitivity);
    const { sections, previewStartMs } = detectSections(features.energy, features.frameRate, audioBuffer.duration);
    const waveform = buildWaveformPeaks(mono, 1000);

    return {
      duration: audioBuffer.duration,
      bpm,
      offsetMs,
      onsets,
      sections,
      previewStartMs,
      waveform,
    };
  }

  return { analyze };
})();
