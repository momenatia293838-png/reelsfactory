import fs from 'node:fs/promises';
import path from 'node:path';
import { OUTPUT_DIR, ensureDirs } from './config.js';
import { getAudioDurationSec } from './elevenlabs.js';

function normalizeArabic(str) {
  return String(str || '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

function charSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = 0; i <= n; i++) dp[i][0] = i;
  for (let j = 0; j <= m; j++) dp[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return 1 - dp[n][m] / Math.max(n, m);
}

/**
 * Align Deepgram STT words against the clean original Arabic script,
 * preserving exact Deepgram start/end timestamps while correcting misheard spellings.
 */
export function alignWordsToOriginalScript(deepgramWords, originalScript) {
  if (!Array.isArray(deepgramWords) || deepgramWords.length === 0) return [];
  const scriptTokens = String(originalScript || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (scriptTokens.length === 0) return deepgramWords;

  const dgNorm = deepgramWords.map((w) => normalizeArabic(w.rawWord || w.word));
  const scNorm = scriptTokens.map((t) => normalizeArabic(t));

  const N = dgNorm.length;
  const M = scNorm.length;
  const gap = -1.0;

  const dp = Array.from({ length: N + 1 }, () => new Float32Array(M + 1));
  for (let i = 1; i <= N; i++) dp[i][0] = i * gap;
  for (let j = 1; j <= M; j++) dp[0][j] = j * gap;

  for (let i = 1; i <= N; i++) {
    for (let j = 1; j <= M; j++) {
      const a = dgNorm[i - 1];
      const b = scNorm[j - 1];
      let sub = -1.2;
      if (a && b) {
        if (a === b) sub = 3.0;
        else {
          const sim = charSimilarity(a, b);
          sub = sim >= 0.45 ? 2.2 * sim : -0.9;
        }
      }
      dp[i][j] = Math.max(
        dp[i - 1][j - 1] + sub,
        dp[i - 1][j] + gap,
        dp[i][j - 1] + gap
      );
    }
  }

  // Backtrack alignment
  const mapped = deepgramWords.map((w) => ({ ...w, deepgramWord: w.word }));
  let i = N, j = M;
  while (i > 0 && j > 0) {
    const a = dgNorm[i - 1];
    const b = scNorm[j - 1];
    const sim = a && b ? (a === b ? 1 : charSimilarity(a, b)) : 0;
    const sub = a && b ? (a === b ? 3.0 : sim >= 0.45 ? 2.2 * sim : -0.9) : -1.2;

    if (Math.abs(dp[i][j] - (dp[i - 1][j - 1] + sub)) < 1e-4) {
      if (sim >= 0.35 || Math.abs(N - M) <= 2) {
        mapped[i - 1].word = scriptTokens[j - 1];
        mapped[i - 1].corrected = mapped[i - 1].deepgramWord !== scriptTokens[j - 1];
      }
      i--;
      j--;
    } else if (Math.abs(dp[i][j] - (dp[i - 1][j] + gap)) < 1e-4) {
      i--;
    } else {
      j--;
    }
  }

  return mapped;
}

export async function transcribeWithDeepgram({
  audioPath,
  apiKey,
  model = 'nova-3',
  language = 'ar',
  originalScript = ''
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('Deepgram API key is required');
  }

  await ensureDirs();
  const targetAudio = audioPath || path.join(OUTPUT_DIR, 'audio.mp3');
  const audioBuffer = await fs.readFile(targetAudio);

  const params = new URLSearchParams({
    model: model || 'nova-3',
    language: language || 'ar',
    smart_format: 'true',
    punctuate: 'true',
    utterances: 'true'
  });

  const url = `https://api.deepgram.com/v1/listen?${params.toString()}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Token ${apiKey.trim()}`,
      'Content-Type': 'audio/mpeg'
    },
    body: audioBuffer
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`Deepgram API error (${res.status}): ${rawText.slice(0, 400)}`);
  }

  const data = JSON.parse(rawText);
  const alternative = data?.results?.channels?.[0]?.alternatives?.[0];
  if (!alternative) {
    throw new Error('Deepgram returned no transcription channels');
  }

  const rawWords = (alternative.words || []).map((w, idx) => ({
    index: idx,
    word: w.punctuated_word || w.word || '',
    rawWord: w.word || '',
    start: Number(w.start) || 0,
    end: Number(w.end) || 0,
    confidence: Number(w.confidence) || 0
  }));

  const words = originalScript
    ? alignWordsToOriginalScript(rawWords, originalScript)
    : rawWords;

  const measuredDuration = await getAudioDurationSec(targetAudio);
  const metaDuration = Number(data?.metadata?.duration) || 0;
  const lastWordEnd = words.length ? words[words.length - 1].end : 0;
  const durationSec = Math.max(measuredDuration, metaDuration, lastWordEnd);

  const result = {
    transcript: originalScript ? words.map((w) => w.word).join(' ') : (alternative.transcript || ''),
    deepgramTranscript: alternative.transcript || '',
    durationSec,
    wordCount: words.length,
    words,
    utterances: data?.results?.utterances || []
  };

  await fs.writeFile(
    path.join(OUTPUT_DIR, 'timestamps.json'),
    JSON.stringify(result, null, 2),
    'utf8'
  );

  return result;
}
