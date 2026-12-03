import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  OUTPUT_DIR, PUBLIC_DIR, PROJECTS_DIR,
  ensureDirs, loadSettings, saveSettings, loadStyleGuide,
  listProjects, saveProject, loadProject, deleteProject
} from './config.js';
import { generateEgyptianScript } from './llm.js';
import { listVoices, generateVoiceover, getAudioDurationSec } from './elevenlabs.js';
import { transcribeWithDeepgram } from './deepgram.js';
import { generateScenes, buildRenderHtml } from './sceneGenerator.js';
import { renderVideo, checkRendererTools } from './renderer.js';
import {
  generatePublishMetadata,
  getYouTubeAuthUrl, handleYouTubeOAuthCallback, uploadToYouTube,
  getTikTokAuthUrl, handleTikTokOAuthCallback, uploadToTikTok
} from './publisher.js';

const HOST = '127.0.0.1';
const PORT = 4301;

const MIME_TYPES = {
  '.html':'.html','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8','.mp4':'video/mp4','.mp3':'audio/mpeg',
  '.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.md':'text/markdown; charset=utf-8'
};
const CONTENT_TYPES = {
  '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8','.mp4':'video/mp4','.mp3':'audio/mpeg',
  '.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.md':'text/markdown; charset=utf-8'
};

const jobs = new Map();

function createJob(type) {
  const id = randomUUID();
  const job = { id, type, status: 'running', step: 'init', percent: 0, message: 'جاري البدء...', result: null, error: null, createdAt: new Date().toISOString(), subscribers: new Set() };
  jobs.set(id, job);
  return job;
}

function updateJob(job, patch) {
  Object.assign(job, patch);
  const payload = JSON.stringify({ id:job.id, type:job.type, status:job.status, step:job.step, percent:job.percent, message:job.message, result:job.result, error:job.error });
  for (const res of job.subscribers) { try { res.write(`data: ${payload}\n\n`); } catch { job.subscribers.delete(res); } }
}

function serializeJob(j) { return { id:j.id, type:j.type, status:j.status, step:j.step, percent:j.percent, message:j.message, result:j.result, error:j.error, createdAt:j.createdAt }; }

function sendJson(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10*1024*1024) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

async function readJsonIfExists(filePath) {
  try { return JSON.parse(await fs.readFile(filePath, 'utf8')); } catch { return null; }
}

function serveStaticFile(req, res, rootDir, relPath) {
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(rootDir, safePath);
  if (!fullPath.startsWith(rootDir)) return sendJson(res, 403, { error: 'Forbidden' });
  if (!existsSync(fullPath)) return sendJson(res, 404, { error: 'Not found' });
  const stat = statSync(fullPath);
  if (stat.isDirectory()) return sendJson(res, 404, { error: 'Not found' });
  const ext = path.extname(fullPath).toLowerCase();
  const contentType = CONTENT_TYPES[ext] || 'application/octet-stream';
  const total = stat.size;
  const range = req.headers.range;
  if (range && (ext === '.mp4' || ext === '.mp3')) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? parseInt(m[1]) : 0;
      const end   = m[2] ? Math.min(parseInt(m[2]), total-1) : total-1;
      if (start >= total || end < start) { res.writeHead(416,{'Content-Range':`bytes */${total}`}); return res.end(); }
      res.writeHead(206,{ 'Content-Range':`bytes ${start}-${end}/${total}`, 'Accept-Ranges':'bytes', 'Content-Length':end-start+1, 'Content-Type':contentType, 'Cache-Control':'no-store' });
      return createReadStream(fullPath, { start, end }).pipe(res);
    }
  }
  res.writeHead(200,{ 'Content-Length':total, 'Content-Type':contentType, 'Accept-Ranges':'bytes', 'Cache-Control':'no-store' });
  createReadStream(fullPath).pipe(res);
}

async function handleApi(req, res, urlObj) {
  const { pathname } = urlObj;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    const tools = await checkRendererTools();
    return sendJson(res, 200, { ok: true, name: 'Reel Studio v2', host: HOST, port: PORT, tools });
  }

  if (method === 'GET'  && pathname === '/api/settings') return sendJson(res, 200, await loadSettings());
  if (method === 'POST' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, await saveSettings(body));
  }

  if (method === 'GET' && pathname === '/api/style-reference') return sendJson(res, 200, { markdown: await loadStyleGuide() });

  if (method === 'GET' && pathname === '/api/project') {
    await ensureDirs();
    const script    = await readJsonIfExists(path.join(OUTPUT_DIR, 'script.json'));
    const timestamps= await readJsonIfExists(path.join(OUTPUT_DIR, 'timestamps.json'));
    const scenesData= await readJsonIfExists(path.join(OUTPUT_DIR, 'scenes.json'));
    const audioExists = existsSync(path.join(OUTPUT_DIR, 'audio.mp3'));
    const videoExists = existsSync(path.join(OUTPUT_DIR, 'final.mp4'));
    const renderExists= existsSync(path.join(OUTPUT_DIR, 'render.html'));
    const audioDurationSec = audioExists ? await getAudioDurationSec(path.join(OUTPUT_DIR, 'audio.mp3')) : 0;
    return sendJson(res, 200, { script, timestamps, scenes: scenesData?.scenes||null, audioUrl: audioExists?'/output/audio.mp3':null, audioDurationSec, videoUrl: videoExists?'/output/final.mp4':null, renderUrl: renderExists?'/output/render.html':null });
  }

  /* ── Projects ───────────────────────────────────────────────── */
  if (method === 'GET' && pathname === '/api/projects') return sendJson(res, 200, await listProjects());

  if (method === 'POST' && pathname === '/api/projects/save') {
    const body = await readJsonBody(req);
    const script = body.script || await readJsonIfExists(path.join(OUTPUT_DIR, 'script.json'));
    const id = body.id || `proj_${Date.now()}`;
    const meta = await saveProject({ id, topic: body.topic || script?.topic || script?.title, script });
    return sendJson(res, 200, meta);
  }

  const loadMatch = pathname.match(/^\/api\/projects\/([^/]+)\/load$/);
  if (method === 'POST' && loadMatch) {
    const { meta, script } = await loadProject(loadMatch[1]);
    return sendJson(res, 200, { meta, script });
  }

  const delMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (method === 'DELETE' && delMatch) {
    await deleteProject(delMatch[1]);
    return sendJson(res, 200, { ok: true });
  }

  // Serve project file assets (video/audio from project folder)
  const projFileMatch = pathname.match(/^\/api\/projects\/([^/]+)\/(final\.mp4|audio\.mp3|render\.html)$/);
  if (method === 'GET' && projFileMatch) {
    return serveStaticFile(req, res, PROJECTS_DIR, `${projFileMatch[1]}/${projFileMatch[2]}`);
  }

  /* ── Script ─────────────────────────────────────────────────── */
  if (method === 'POST' && pathname === '/api/script') {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const scriptData = await generateEgyptianScript({
      topic: body.topic,
      extraNotes: body.extraNotes,
      durationSeconds: body.durationSeconds || 30,
      llmSettings: settings.llm
    });
    scriptData.topic = body.topic;
    await ensureDirs();
    await fs.writeFile(path.join(OUTPUT_DIR, 'script.json'), JSON.stringify(scriptData, null, 2), 'utf8');
    return sendJson(res, 200, scriptData);
  }

  /* ── Voices ──────────────────────────────────────────────────── */
  if (method === 'POST' && pathname === '/api/voices') {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    return sendJson(res, 200, { voices: await listVoices(body.apiKey ?? settings.elevenlabs.apiKey) });
  }

  /* ── Voiceover / TTS ─────────────────────────────────────────── */
  if (method === 'POST' && (pathname === '/api/voiceover' || pathname === '/api/tts')) {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const savedScript = await readJsonIfExists(path.join(OUTPUT_DIR, 'script.json'));
    const result = await generateVoiceover({
      text:      body.text || savedScript?.cleanNarrationText || savedScript?.fullScript,
      apiKey:    body.apiKey    ?? settings.elevenlabs.apiKey,
      voiceId:   body.voiceId   ?? settings.elevenlabs.voiceId,
      modelId:   body.modelId   ?? settings.elevenlabs.modelId,
      speed:     body.speed     ?? settings.elevenlabs.speed,
      stability: body.stability ?? settings.elevenlabs.stability
    });
    return sendJson(res, 200, result);
  }

  /* ── Timestamps ──────────────────────────────────────────────── */
  if (method === 'POST' && pathname === '/api/timestamps') {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const savedScript = await readJsonIfExists(path.join(OUTPUT_DIR, 'script.json'));
    const result = await transcribeWithDeepgram({
      audioPath: body.audioPath || path.join(OUTPUT_DIR, 'audio.mp3'),
      apiKey:    body.apiKey   ?? settings.deepgram.apiKey,
      model:     body.model    ?? settings.deepgram.model,
      language:  body.language ?? settings.deepgram.language,
      originalScript: body.scriptText || savedScript?.fullScript || ''
    });
    return sendJson(res, 200, result);
  }

  /* ── Scenes ──────────────────────────────────────────────────── */
  if (method === 'POST' && pathname === '/api/scenes') {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const scriptData     = body.script     || await readJsonIfExists(path.join(OUTPUT_DIR, 'script.json'));
    const timestampsData = body.timestamps || await readJsonIfExists(path.join(OUTPUT_DIR, 'timestamps.json'));
    if (!scriptData) return sendJson(res, 400, { error: 'Script data is missing — generate a script first' });

    if (Array.isArray(body.editedScenes) && body.editedScenes.length > 0) {
      const dur = timestampsData?.durationSec || body.editedScenes[body.editedScenes.length-1].end || 15;
      const html = buildRenderHtml({ title: scriptData.title||body.topic, scenes: body.editedScenes, words: timestampsData?.words||[], durationSec: dur, theme: settings.theme });
      await fs.writeFile(path.join(OUTPUT_DIR,'scenes.json'), JSON.stringify({ title: scriptData.title||body.topic, durationSec: dur, scenes: body.editedScenes },null,2),'utf8');
      await fs.writeFile(path.join(OUTPUT_DIR,'render.html'), html,'utf8');
      return sendJson(res, 200, { durationSec: dur, scenes: body.editedScenes, renderUrl: '/output/render.html' });
    }

    const result = await generateScenes({ topic: body.topic||scriptData.topic||scriptData.title, scriptData, timestampsData: timestampsData||{ words:[], durationSec:15 }, llmSettings: settings.llm, skipLlm: Boolean(body.skipLlm), theme: settings.theme });
    return sendJson(res, 200, result);
  }

  /* ── Render (async job) ──────────────────────────────────────── */
  if (method === 'POST' && pathname === '/api/render') {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const scenesJson = await readJsonIfExists(path.join(OUTPUT_DIR, 'scenes.json'));
    const job = createJob('render');
    updateJob(job, { step:'render', percent:2, message:'جاري تجهيز التصيير...' });
    (async()=>{
      try {
        const r = await renderVideo({ durationSec: body.durationSec||scenesJson?.durationSec, fps: body.fps||settings.render.fps, width: settings.render.width, height: settings.render.height, onProgress: p=>updateJob(job,{ step:'render', percent:p.percent, message:p.message }) });
        updateJob(job,{ status:'completed', step:'done', percent:100, message:'تم تصيير الفيديو النهائي بنجاح!', result:r });
      } catch(err) { updateJob(job,{ status:'failed', message:err.message, error:err.message }); }
    })();
    return sendJson(res, 202, { jobId: job.id, job: serializeJob(job) });
  }

  /* ── Full pipeline (async job) ───────────────────────────────── */
  if (method === 'POST' && pathname === '/api/generate') {
    const body = await readJsonBody(req);
    if (!body.topic?.trim()) return sendJson(res, 400, { error: 'يرجى إدخال موضوع الفيديو أولاً' });
    const settings = await loadSettings();
    const job = createJob('full_pipeline');
    const projectId = `proj_${Date.now()}`;

    (async()=>{
      try {
        updateJob(job,{ step:'script', percent:5, message:'1/5 جاري كتابة السكريبت باللهجة المصرية...' });
        const scriptData = await generateEgyptianScript({ topic: body.topic, extraNotes: body.extraNotes||'', durationSeconds: body.durationSeconds || 30, llmSettings: settings.llm });
        scriptData.topic = body.topic;
        await fs.writeFile(path.join(OUTPUT_DIR,'script.json'), JSON.stringify(scriptData,null,2),'utf8');

        updateJob(job,{ step:'voiceover', percent:22, message:'2/5 جاري توليد التعليق الصوتي عبر ElevenLabs...' });
        const voResult = await generateVoiceover({ text: scriptData.cleanNarrationText || scriptData.fullScript, apiKey: settings.elevenlabs.apiKey, voiceId: settings.elevenlabs.voiceId, modelId: settings.elevenlabs.modelId, speed: settings.elevenlabs.speed, stability: settings.elevenlabs.stability });

        updateJob(job,{ step:'timestamps', percent:42, message:'3/5 جاري استخراج توقيت كل كلمة عبر Deepgram...' });
        const tsResult = await transcribeWithDeepgram({ audioPath: voResult.audioPath, apiKey: settings.deepgram.apiKey, model: settings.deepgram.model, language: settings.deepgram.language, originalScript: scriptData.fullScript || '' });

        updateJob(job,{ step:'scenes', percent:58, message:'4/5 جاري تصميم مشاهد الموشن جرافيكس المزامنة...' });
        const scenesResult = await generateScenes({ topic: body.topic, scriptData, timestampsData: tsResult, llmSettings: settings.llm, theme: settings.theme });

        updateJob(job,{ step:'render', percent:70, message:'5/5 جاري التقاط الإطارات ودمج الفيديو عبر FFmpeg...' });
        const renderResult = await renderVideo({ durationSec: scenesResult.durationSec, fps: settings.render.fps, width: settings.render.width, height: settings.render.height, onProgress: p=>updateJob(job,{ step:'render', percent: Math.min(99,Math.round(70+(p.percent/100)*29)), message:p.message }) });

        // Auto-save project
        await saveProject({ id: projectId, topic: body.topic, script: scriptData });

        updateJob(job,{ status:'completed', step:'done', percent:100, message:'تم إنتاج الريلز النهائي بنجاح!',
          result:{ projectId, script:scriptData, voiceover:voResult, timestamps:tsResult, scenes:scenesResult.scenes, render:renderResult }
        });
      } catch(err) { updateJob(job,{ status:'failed', message:err.message, error:err.message }); }
    })();
    return sendJson(res, 202, { jobId: job.id, job: serializeJob(job) });
  }

  /* ── SSE Job Stream ──────────────────────────────────────────── */
  const evMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/events$/);
  if (method === 'GET' && evMatch) {
    const job = jobs.get(evMatch[1]);
    if (!job) return sendJson(res, 404, { error: 'Job not found' });
    res.writeHead(200,{ 'Content-Type':'text/event-stream; charset=utf-8', 'Cache-Control':'no-cache', 'Connection':'keep-alive' });
    res.write(`data: ${JSON.stringify(serializeJob(job))}\n\n`);
    job.subscribers.add(res);
    req.on('close', ()=>job.subscribers.delete(res));
    return;
  }

  const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (method === 'GET' && jobMatch) {
    const job = jobs.get(jobMatch[1]);
    if (!job) return sendJson(res, 404, { error: 'Job not found' });
    return sendJson(res, 200, serializeJob(job));
  }

  /* ── OAuth2 & Multi-Platform Publishing ──────────────────────── */
  if (method === 'GET' && pathname === '/api/oauth/youtube/url') {
    const settings = await loadSettings();
    return sendJson(res, 200, { url: getYouTubeAuthUrl(settings) });
  }
  if (method === 'POST' && pathname === '/api/oauth/youtube/disconnect') {
    await saveSettings({ youtube: { refreshToken:'', accessToken:'', tokenExpiry:0, channelTitle:'', channelAvatar:'' } });
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'GET' && pathname === '/api/oauth/tiktok/url') {
    const settings = await loadSettings();
    return sendJson(res, 200, { url: getTikTokAuthUrl(settings) });
  }
  if (method === 'POST' && pathname === '/api/oauth/tiktok/disconnect') {
    await saveSettings({ tiktok: { accessToken:'', refreshToken:'', tokenExpiry:0, openId:'', displayName:'', username:'', avatarUrl:'' } });
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'GET' && pathname === '/api/publish/metadata') {
    const script = await readJsonIfExists(path.join(OUTPUT_DIR, 'script.json'));
    return sendJson(res, 200, generatePublishMetadata({ script, topic: urlObj.searchParams.get('topic') || '' }));
  }

  if (method === 'POST' && pathname === '/api/publish') {
    const body = await readJsonBody(req);
    const settings = await loadSettings();
    const targets = body.targets || {};
    if (!targets.youtube && !targets.tiktok) {
      return sendJson(res, 400, { error: 'يرجى اختيار منصة واحدة على الأقل (YouTube Shorts أو TikTok)' });
    }

    const savedScript = await readJsonIfExists(path.join(OUTPUT_DIR, 'script.json'));
    const fallbackMeta = generatePublishMetadata({ script: savedScript, topic: body.topic || '' });
    const title = (body.title || fallbackMeta.title).trim();
    const description = (body.description || fallbackMeta.description).trim();
    const tags = Array.isArray(body.tags) ? body.tags : fallbackMeta.tags;
    const videoPath = path.join(OUTPUT_DIR, 'final.mp4');

    const results = {};
    let hasSuccess = false;

    if (targets.youtube) {
      try {
        results.youtube = await uploadToYouTube({
          videoPath, title, description, tags,
          privacyStatus: body.youtubePrivacy || settings.youtube?.defaultPrivacy,
          settings
        });
        hasSuccess = true;
      } catch (err) {
        results.youtube = { ok: false, platform: 'youtube', error: err.message };
      }
    }

    if (targets.tiktok) {
      try {
        results.tiktok = await uploadToTikTok({
          videoPath,
          title: `${title}\n${description}`.slice(0, 2200),
          privacyLevel: body.tiktokPrivacy || settings.tiktok?.defaultPrivacy,
          settings
        });
        hasSuccess = true;
      } catch (err) {
        results.tiktok = { ok: false, platform: 'tiktok', error: err.message };
      }
    }

    return sendJson(res, hasSuccess ? 200 : 400, { ok: hasSuccess, results });
  }

  return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
}

function sendOAuthHtml(res, { ok, platform, title, message }) {
  res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"/><title>${title}</title>
  <style>body{font-family:'Segoe UI',Tahoma,sans-serif;background:#0D1117;color:#E6EDF3;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}
  .box{background:#161B22;border:1px solid ${ok ? '#3FB950' : '#F85149'};border-radius:16px;padding:28px 36px;max-width:440px}</style></head>
  <body><div class="box"><h2>${ok ? '✅' : '❌'} ${title}</h2><p>${message}</p><p style="color:#7D8590;font-size:13px">ستُغلق هذه النافذة تلقائياً...</p></div>
  <script>try{window.opener&&window.opener.postMessage({type:'oauth-connected',platform:'${platform}',ok:${ok}},'*')}catch(_){}
  setTimeout(()=>window.close(),1800);</script></body></html>`);
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj   = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const { pathname } = urlObj;

    if (pathname === '/oauth2callback/youtube') {
      try {
        const ch = await handleYouTubeOAuthCallback({
          code: urlObj.searchParams.get('code'),
          state: urlObj.searchParams.get('state'),
          error: urlObj.searchParams.get('error')
        });
        return sendOAuthHtml(res, { ok: true, platform: 'youtube', title: 'تم ربط قناة يوتيوب', message: `تم ربط: ${ch.channelTitle}` });
      } catch (err) {
        return sendOAuthHtml(res, { ok: false, platform: 'youtube', title: 'فشل ربط يوتيوب', message: err.message });
      }
    }

    if (pathname === '/oauth2callback/tiktok') {
      try {
        const tt = await handleTikTokOAuthCallback({
          code: urlObj.searchParams.get('code'),
          state: urlObj.searchParams.get('state'),
          error: urlObj.searchParams.get('error'),
          error_description: urlObj.searchParams.get('error_description')
        });
        return sendOAuthHtml(res, { ok: true, platform: 'tiktok', title: 'تم ربط حساب تيك توك', message: `تم ربط: ${tt.username ? '@' + tt.username : tt.displayName}` });
      } catch (err) {
        return sendOAuthHtml(res, { ok: false, platform: 'tiktok', title: 'فشل ربط تيك توك', message: err.message });
      }
    }

    if (pathname.startsWith('/api/')) return await handleApi(req, res, urlObj);
    if (pathname.startsWith('/output/')) return serveStaticFile(req, res, OUTPUT_DIR, pathname.slice('/output/'.length));

    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    serveStaticFile(req, res, PUBLIC_DIR, rel);
  } catch (err) {
    console.error('[Server Error]', err);
    if (!res.headersSent) sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

// Keep the process alive on unhandled async errors (e.g. a failed render job)
process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]', reason instanceof Error ? reason.message : reason);
});
process.on('uncaughtException', (err) => {
  console.error('[UncaughtException]', err.message);
});

await ensureDirs();
server.listen(PORT, HOST, () => console.log(`Reel Studio v2 listening on http://${HOST}:${PORT}`));
