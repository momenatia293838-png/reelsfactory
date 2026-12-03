import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { OUTPUT_DIR, ensureDirs } from './config.js';
import { sanitizeTtsText } from './llm.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_GEMINI_TTS_MODEL = 'gemini-2.5-flash-preview-tts';

// Prebuilt Gemini TTS voices (Google AI Studio). Gemini has no "list voices"
// endpoint, so this static list is returned by listVoices().
export const GEMINI_TTS_VOICES = [
  { voice_id: 'Kore',          name: 'Kore (رجل - ثابت وواضح)',        category: 'gemini' },
  { voice_id: 'Charon',        name: 'Charon (رجل - إخباري)',           category: 'gemini' },
  { voice_id: 'Iapetus',       name: 'Iapetus (رجل - واضح)',            category: 'gemini' },
  { voice_id: 'Alnilam',       name: 'Alnilam (رجل - حازم)',            category: 'gemini' },
  { voice_id: 'Rasalgethi',    name: 'Rasalgethi (رجل - معلوماتي)',     category: 'gemini' },
  { voice_id: 'Schedar',       name: 'Schedar (رجل - متزن)',            category: 'gemini' },
  { voice_id: 'Gacrux',        name: 'Gacrux (رجل - ناضج)',             category: 'gemini' },
  { voice_id: 'Zubenelgenubi', name: 'Zubenelgenubi (رجل - عادي)',      category: 'gemini' },
  { voice_id: 'Sadaltager',    name: 'Sadaltager (رجل - واسع المعرفة)', category: 'gemini' },
  { voice_id: 'Algieba',       name: 'Algieba (رجل - ناعم)',            category: 'gemini' },
  { voice_id: 'Zephyr',        name: 'Zephyr (بنت - مشرقة)',            category: 'gemini' },
  { voice_id: 'Leda',          name: 'Leda (بنت - شابة)',               category: 'gemini' },
  { voice_id: 'Aoede',         name: 'Aoede (بنت - خفيفة)',             category: 'gemini' },
  { voice_id: 'Callirrhoe',    name: 'Callirrhoe (بنت - مرتاحة)',       category: 'gemini' },
  { voice_id: 'Despina',       name: 'Despina (بنت - ناعمة)',           category: 'gemini' },
  { voice_id: 'Erinome',       name: 'Erinome (بنت - واضحة)',           category: 'gemini' },
  { voice_id: 'Achernar',      name: 'Achernar (بنت - هادئة)',          category: 'gemini' },
  { voice_id: 'Vindemiatrix',  name: 'Vindemiatrix (بنت - رقيقة)',      category: 'gemini' },
  { voice_id: 'Sadachbia',     name: 'Sadachbia (بنت - حيوية)',         category: 'gemini' },
  { voice_id: 'Sulafat',       name: 'Sulafat (بنت - دافئة)',           category: 'gemini' }
].map((v) => ({ ...v, labels: {}, preview_url: '' }));

export async function getAudioDurationSec(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath
    ]);
    const dur = parseFloat(stdout.trim());
    return Number.isFinite(dur) ? dur : 0;
  } catch {
    return 0;
  }
}

export async function listVoices(apiKey) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('مفتاح Google AI Studio (Gemini) API مطلوب');
  }

  // Validate the key cheaply against the models endpoint
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
    method: 'GET',
    headers: { 'x-goog-api-key': apiKey.trim() }
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Gemini API key error (${res.status}): ${text.slice(0, 300)}`);
  }

  return GEMINI_TTS_VOICES;
}

export async function generateVoiceover({
  text,
  apiKey,
  voiceId,               // reused field: carries the Gemini voice name (e.g. "Kore")
  modelId = DEFAULT_GEMINI_TTS_MODEL,
  speed = 1.0,
  stability              // accepted for compatibility, Gemini TTS has no stability control
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('مفتاح Google AI Studio (Gemini) API مطلوب — هاته من aistudio.google.com');
  }
  const voiceName = String(voiceId || 'kore').trim().split(/[\s(]/)[0].toLowerCase();
  if (!voiceName) {
    throw new Error('اختر صوتاً من الإعدادات أولاً');
  }
  if (!text || !text.trim()) {
    throw new Error('Script text is required for voiceover');
  }

  const cleanText = sanitizeTtsText(text);
  if (!cleanText) {
    throw new Error('No clean Arabic narration text found for voiceover');
  }

  await ensureDirs();

  const model = (modelId || DEFAULT_GEMINI_TTS_MODEL).trim();
  const clampedSpeed = Math.min(1.5, Math.max(0.7, Number(speed) || 1.0));

  // Style instructions steer the accent/delivery; the narration itself follows.
  const promptText =
    'اقرأ النص التالي باللهجة المصرية العامية، بصوت واضح وحيوي وإيقاع سريع مناسب لفيديو علمي قصير:\n' +
    cleanText;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  let part = null;
  let lastReason = '';
  for (let attempt = 1; attempt <= 4 && !part; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey.trim(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName } }
          }
        }
      })
    });

    if (!res.ok) {
      const errText = await res.text();
      if (res.status >= 500 || res.status === 429) {
        lastReason = `HTTP ${res.status}`;
        await new Promise((r) => setTimeout(r, 1500 * attempt));
        continue;
      }
      throw new Error(`Gemini TTS error (${res.status}): ${errText.slice(0, 400)}`);
    }

    const data = await res.json();
    part = (data?.candidates?.[0]?.content?.parts || []).find((p) => p?.inlineData?.data);
    if (!part) {
      lastReason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || 'no audio';
      console.warn(`Gemini TTS attempt ${attempt} gave no audio (${lastReason})`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  if (!part) {
    throw new Error(`Gemini لم يُرجع صوتاً بعد 4 محاولات (${lastReason}) — جرّب صوتاً آخر أو موديل TTS آخر`);
  }

  // Gemini returns raw PCM (audio/L16;rate=24000), convert to MP3 via FFmpeg
  const pcmBuffer = Buffer.from(part.inlineData.data, 'base64');
  const rateMatch = String(part.inlineData.mimeType || '').match(/rate=(\d+)/);
  const sampleRate = rateMatch ? Number(rateMatch[1]) : 24000;

  const pcmPath = path.join(OUTPUT_DIR, 'voiceover.pcm');
  const outPath = path.join(OUTPUT_DIR, 'audio.mp3');
  await fs.writeFile(pcmPath, pcmBuffer);

  const ffArgs = ['-y', '-f', 's16le', '-ar', String(sampleRate), '-ac', '1', '-i', pcmPath];
  if (Math.abs(clampedSpeed - 1) > 0.001) {
    ffArgs.push('-filter:a', `atempo=${clampedSpeed}`);
  }
  ffArgs.push('-codec:a', 'libmp3lame', '-q:a', '4', outPath);

  try {
    await execFileAsync('ffmpeg', ffArgs);
  } catch {
    throw new Error('فشل تحويل الصوت إلى MP3 — تأكد أن FFmpeg مثبت وموجود في PATH');
  } finally {
    await fs.unlink(pcmPath).catch(() => {});
  }

  const stat = await fs.stat(outPath);
  const durationSec = await getAudioDurationSec(outPath);

  return {
    audioPath: outPath,
    audioUrl: '/output/audio.mp3',
    bytes: stat.size,
    durationSec
  };
}
