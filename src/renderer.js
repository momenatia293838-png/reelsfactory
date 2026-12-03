import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { OUTPUT_DIR, ensureDirs } from './config.js';
import { getAudioDurationSec } from './elevenlabs.js';

const execFileAsync = promisify(execFile);

export async function checkRendererTools() {
  let ffmpegOk = false;
  let ffmpegVersion = '';
  let playwrightOk = false;

  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version']);
    ffmpegOk = true;
    ffmpegVersion = stdout.split('\n')[0]?.trim() || 'installed';
  } catch {
    ffmpegOk = false;
  }

  try {
    const execPath = chromium.executablePath();
    playwrightOk = Boolean(execPath && existsSync(execPath));
  } catch {
    playwrightOk = false;
  }

  return {
    ffmpeg: { ok: ffmpegOk, version: ffmpegVersion },
    playwright: { ok: playwrightOk }
  };
}

export async function renderVideo({
  renderHtmlPath,
  audioPath,
  outputPath,
  durationSec,
  fps = 30,
  width = 1080,
  height = 1920,
  onProgress
}) {
  await ensureDirs();

  const htmlFile = renderHtmlPath || path.join(OUTPUT_DIR, 'render.html');
  if (!existsSync(htmlFile)) {
    throw new Error('render.html not found — generate scenes first');
  }

  const audioFile = audioPath || path.join(OUTPUT_DIR, 'audio.mp3');
  const hasAudio = existsSync(audioFile);

  let effectiveDuration = Number(durationSec) || 0;
  if (hasAudio) {
    const audioDur = await getAudioDurationSec(audioFile);
    if (audioDur > 0) {
      effectiveDuration = Math.max(effectiveDuration, audioDur);
    }
  }
  if (effectiveDuration <= 0) {
    effectiveDuration = 10;
  }

  const outFile = outputPath || path.join(OUTPUT_DIR, 'final.mp4');
  const safeFps = Math.min(60, Math.max(15, Number(fps) || 30));
  const totalFrames = Math.max(1, Math.ceil(effectiveDuration * safeFps));

  onProgress?.({ percent: 5, message: `جاري تشغيل المتصفح (Chromium ${width}x${height})...` });

  const browser = await chromium.launch({ headless: true });
  let ffmpegProc = null;

  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1
    });
    const page = await context.newPage();

    const fileUrl = `${pathToFileURL(htmlFile).href}?capture=1`;
    // Use domcontentloaded to avoid waiting forever for CDN resources (fonts/GSAP)
    // in offline/sandbox contexts. The script tag is inline so it always runs.
    await page.goto(fileUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });

    // Poll for __setVideoTime (defined synchronously by the IIFE in render.html)
    let fnReady = false;
    for (let i = 0; i < 60; i++) {
      fnReady = await page.evaluate(() => typeof window.__setVideoTime === 'function');
      if (fnReady) break;
      await new Promise(r => setTimeout(r, 100));
    }
    if (!fnReady) {
      throw new Error('render.html did not expose window.__setVideoTime within 6s — check render.html');
    }

    // Prime time=0 and wait for iframes to get their initial frame
    await page.evaluate(() => { try { window.__setVideoTime(0); } catch(_){} });
    await new Promise(r => setTimeout(r, 800));

    const ffmpegArgs = [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'mjpeg',
      '-framerate', String(safeFps),
      '-i', '-'
    ];

    if (hasAudio) {
      ffmpegArgs.push('-i', audioFile);
    }

    ffmpegArgs.push(
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      '-t', String(effectiveDuration.toFixed(3))
    );

    if (hasAudio) {
      ffmpegArgs.push('-c:a', 'aac', '-b:a', '192k');
    }

    ffmpegArgs.push('-movflags', '+faststart', outFile);

    ffmpegProc = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'ignore', 'pipe'] });

    let ffmpegStderr = '';
    ffmpegProc.stderr.on('data', (chunk) => {
      ffmpegStderr += chunk.toString();
      if (ffmpegStderr.length > 8000) {
        ffmpegStderr = ffmpegStderr.slice(-8000);
      }
    });

    const ffmpegDone = new Promise((resolve, reject) => {
      ffmpegProc.on('error', reject);
      ffmpegProc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`FFmpeg exited with code ${code}: ${ffmpegStderr.slice(-500)}`));
      });
    });

    for (let frame = 0; frame < totalFrames; frame++) {
      const t = frame / safeFps;
      await page.evaluate((time) => window.__setVideoTime(time), t);
      const frameBuffer = await page.screenshot({ type: 'jpeg', quality: 94 });

      if (!ffmpegProc.stdin.write(frameBuffer)) {
        await once(ffmpegProc.stdin, 'drain');
      }

      if (frame === 0 || frame % Math.max(1, Math.floor(totalFrames / 25)) === 0 || frame === totalFrames - 1) {
        const pct = Math.min(96, Math.round(10 + ((frame + 1) / totalFrames) * 85));
        onProgress?.({
          frame: frame + 1,
          totalFrames,
          percent: pct,
          message: `جاري تصيير الإطارات ${frame + 1} / ${totalFrames} (${pct}%)`
        });
      }
    }

    ffmpegProc.stdin.end();
    onProgress?.({ percent: 97, message: 'جاري دمج الصوت والفيديو عبر FFmpeg...' });
    await ffmpegDone;

    const stats = await fs.stat(outFile);
    onProgress?.({ percent: 100, message: 'تم إنتاج الفيديو بنجاح!' });

    return {
      videoPath: outFile,
      videoUrl: '/output/final.mp4',
      bytes: stats.size,
      durationSec: effectiveDuration,
      fps: safeFps,
      totalFrames
    };
  } finally {
    if (ffmpegProc && !ffmpegProc.killed && ffmpegProc.exitCode === null) {
      try {
        ffmpegProc.stdin.end();
      } catch {}
    }
    await browser.close();
  }
}
