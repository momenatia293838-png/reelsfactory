import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { OUTPUT_DIR, ensureDirs } from './config.js';
import { sanitizeTtsText } from './llm.js';

const execFileAsync = promisify(execFile);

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
    throw new Error('ElevenLabs API key is required');
  }

  const res = await fetch('https://api.elevenlabs.io/v1/voices', {
    method: 'GET',
    headers: {
      'xi-api-key': apiKey.trim()
    }
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`ElevenLabs voices error (${res.status}): ${text.slice(0, 300)}`);
  }

  const data = JSON.parse(text);
  const voices = Array.isArray(data.voices) ? data.voices : [];
  return voices.map((v) => ({
    voice_id: v.voice_id,
    name: v.name,
    category: v.category || 'general',
    labels: v.labels || {},
    preview_url: v.preview_url || ''
  }));
}

export async function generateVoiceover({
  text,
  apiKey,
  voiceId,
  modelId = 'eleven_multilingual_v2',
  speed = 1.05,
  stability = 0.45
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('ElevenLabs API key is required');
  }
  if (!voiceId || !voiceId.trim()) {
    throw new Error('ElevenLabs Voice ID is required (load voices and select one in Settings)');
  }
  if (!text || !text.trim()) {
    throw new Error('Script text is required for voiceover');
  }

  const cleanText = sanitizeTtsText(text);
  if (!cleanText) {
    throw new Error('No clean Arabic narration text found for voiceover');
  }

  await ensureDirs();

  const clampedSpeed = Math.min(1.2, Math.max(0.7, Number(speed) || 1.0));
  const clampedStability = Math.min(1, Math.max(0, Number(stability) || 0.5));

  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId.trim())}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey.trim(),
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg'
    },
    body: JSON.stringify({
      text: cleanText,
      model_id: modelId || 'eleven_multilingual_v2',
      voice_settings: {
        stability: clampedStability,
        similarity_boost: 0.78,
        speed: clampedSpeed
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`ElevenLabs TTS error (${res.status}): ${errText.slice(0, 400)}`);
  }

  const arrayBuffer = await res.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const outPath = path.join(OUTPUT_DIR, 'audio.mp3');
  await fs.writeFile(outPath, buffer);

  const durationSec = await getAudioDurationSec(outPath);

  return {
    audioPath: outPath,
    audioUrl: '/output/audio.mp3',
    bytes: buffer.length,
    durationSec
  };
}
