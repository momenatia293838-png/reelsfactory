/* ══════════════════════════════════════════════
   Reel Studio v2 — app.js
   Node-graph canvas, sidebar projects,
   Auto/Approve pipeline, theme engine
   ══════════════════════════════════════════════ */

/* ── Utils ─────────────────────────────────── */
const $ = id => document.getElementById(id);
const qs = (sel, el = document) => el.querySelector(sel);
const qsa = (sel, el = document) => [...el.querySelectorAll(sel)];

async function api(url, opts = {}) {
  const r = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}

function showError(msg) {
  const b = $('errorBanner');
  if (!msg) { b.classList.add('hidden'); b.textContent = ''; return; }
  b.textContent = msg;
  b.classList.remove('hidden');
}

/* ── State ─────────────────────────────────── */
const state = {
  settings: null,
  script: null,
  timestamps: null,
  scenes: null,
  audioUrl: null,
  videoUrl: null,
  renderUrl: null,
  currentProjectId: null,
  globalAuto: false,          // true = run all automatically
  previewTab: 'mp4',
  graphScale: 1,
  graphOffsetX: 0,
  graphOffsetY: 0,
  publishTargets: { youtube: true, tiktok: true },
  publishMeta: null,
  publishResults: null,
  durationSeconds: 30
};

/* ═══════════════════════════════════════════════
   NODE GRAPH ENGINE
   ═══════════════════════════════════════════════ */

const NODE_DEFS = [
  {
    id: 'topic',    icon: '📝', title: 'الموضوع والفكرة',
    desc: 'أدخل الموضوع واضغط Run لكتابة السكريبت',
    x: 60,  y: 180,
    outputs: ['script']
  },
  {
    id: 'script',   icon: '✍', title: 'السكريبت (طب إزاي؟)',
    desc: 'توليد نص بالأسلوب المصري: هوك + سؤال وجواب',
    x: 380, y: 100,
    outputs: ['voiceover']
  },
  {
    id: 'voiceover',icon: '🎙', title: 'التعليق الصوتي',
    desc: 'تحويل السكريبت لصوت عربي عبر ElevenLabs',
    x: 700, y: 60,
    outputs: ['timestamps']
  },
  {
    id: 'timestamps',icon:'⏱', title: 'توقيت الكلمات',
    desc: 'استخراج توقيت كل كلمة عبر Deepgram nova-3',
    x: 1020,y: 120,
    outputs: ['scenes']
  },
  {
    id: 'scenes',   icon: '🎨', title: 'مشاهد الموشن',
    desc: 'بناء مشاهد HTML/CSS/GSAP مزامنة + أيقونات Iconify',
    x: 1020,y: 360,
    outputs: ['render']
  },
  {
    id: 'render',   icon: '🎬', title: 'الفيديو النهائي',
    desc: 'Playwright + FFmpeg → 1080×1920 final.mp4',
    x: 700, y: 420,
    outputs: ['publish']
  },
  {
    id: 'publish',  icon: '🚀', title: 'النشر والمشاركة',
    desc: 'رفع مباشر إلى YouTube Shorts و TikTok',
    x: 380, y: 420,
    outputs: []
  }
];

const nodeStates = {};
NODE_DEFS.forEach(n => {
  nodeStates[n.id] = { status: 'idle', result: null, error: null, auto: false };
});

/* Build DOM nodes */
function buildNodeEl(def) {
  const ns = nodeStates[def.id];
  const el = document.createElement('div');
  el.className = 'node';
  el.id = `node-${def.id}`;
  el.style.left = def.x + 'px';
  el.style.top  = def.y + 'px';
  el.innerHTML = `
    <div class="node-header">
      <div class="node-icon">${def.icon}</div>
      <div class="node-title">${def.title}</div>
      <div class="node-status-dot status-idle" id="dot-${def.id}"></div>
    </div>
    <div class="node-body">
      <div class="node-desc" id="desc-${def.id}">${def.desc}</div>
      ${def.id === 'publish' ? `
        <div class="publish-targets">
          <label class="target-pill"><input type="checkbox" id="pubYt" ${state.publishTargets.youtube ? 'checked' : ''}/> YouTube Shorts</label>
          <label class="target-pill"><input type="checkbox" id="pubTt" ${state.publishTargets.tiktok ? 'checked' : ''}/> TikTok</label>
        </div>` : ''}
      <div class="node-result hidden" id="result-${def.id}"></div>
      <div class="node-error-msg hidden" id="nerr-${def.id}"></div>
    </div>
    <div class="node-footer">
      <label class="node-auto-toggle" title="Auto: تشغيل تلقائي بعد الخطوة السابقة">
        <input type="checkbox" id="auto-${def.id}"/>
        <div class="nat-track"><div class="nat-thumb"></div></div>
        <span>Auto</span>
      </label>
      <div style="display:flex;gap:5px;">
        ${def.id !== 'topic' ? `<button class="node-preview-btn" id="prev-${def.id}">👁</button>` : ''}
        <button class="node-run-btn" id="run-${def.id}">${def.id === 'publish' ? '🚀 نشر الآن' : '▶ Run'}</button>
      </div>
    </div>`;
  return el;
}

function getNodeCenter(nodeId) {
  const el = $(`node-${nodeId}`);
  if (!el) return { x: 0, y: 0 };
  const left = parseFloat(el.style.left) || 0;
  const top  = parseFloat(el.style.top)  || 0;
  return { x: left + 130, y: top + 70 };
}

function buildBezier(x1, y1, x2, y2) {
  const dx = Math.abs(x2 - x1) * 0.55;
  return `M${x1},${y1} C${x1 - dx},${y1} ${x2 + dx},${y2} ${x2},${y2}`;
}

function updateEdges() {
  const svg = $('edgesSvg');
  svg.innerHTML = '';
  for (const def of NODE_DEFS) {
    for (const toId of def.outputs) {
      const from = getNodeCenter(def.id);
      const to   = getNodeCenter(toId);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const nsFrom = nodeStates[def.id];
      const nsTo   = nodeStates[toId];
      let cls = 'edge-path';
      if (nsFrom.status === 'running' || nsTo.status === 'running') cls += ' active';
      else if (nsFrom.status === 'done' && nsTo.status === 'done') cls += ' done';
      path.setAttribute('d', buildBezier(from.x, from.y, to.x, to.y));
      path.setAttribute('class', cls);
      svg.appendChild(path);
    }
  }
}

/* Node visual state update */
function setNodeStatus(nodeId, status, resultText = '', errorText = '') {
  const ns = nodeStates[nodeId];
  ns.status = status;
  const el  = $(`node-${nodeId}`);
  const dot = $(`dot-${nodeId}`);
  const res = $(`result-${nodeId}`);
  const err = $(`nerr-${nodeId}`);
  if (!el) return;

  el.className = 'node' + (status === 'running' ? ' node-running' : status === 'done' ? ' node-done' : status === 'error' ? ' node-error' : '');
  dot.className = `node-status-dot status-${status === 'idle' ? 'idle' : status === 'running' ? 'running' : status === 'done' ? 'done' : 'error'}`;

  if (resultText) { res.textContent = '✓ ' + resultText; res.classList.remove('hidden'); } else { res.classList.add('hidden'); }
  if (errorText)  { err.textContent = '✗ ' + errorText;  err.classList.remove('hidden'); } else { err.classList.add('hidden'); }
  updateEdges();
}

/* ── Canvas panning + zooming ──────────────── */
function applyTransform() {
  const canvas = $('graphCanvas');
  const svg    = $('edgesSvg');
  const tx     = `translate(${state.graphOffsetX}px,${state.graphOffsetY}px) scale(${state.graphScale})`;
  canvas.style.transform = tx;
  svg.style.transformOrigin = '0 0';
  svg.style.transform = `translate(${state.graphOffsetX}px,${state.graphOffsetY}px) scale(${state.graphScale})`;
}

function initCanvasPan() {
  const wrap = $('canvasWrap');
  let dragging = false, startX = 0, startY = 0, ox = 0, oy = 0;

  wrap.addEventListener('mousedown', e => {
    if (e.target.closest('.node') || e.target.closest('.zoom-controls')) return;
    dragging = true; startX = e.clientX; startY = e.clientY;
    ox = state.graphOffsetX; oy = state.graphOffsetY;
    wrap.style.cursor = 'grabbing';
  });
  window.addEventListener('mousemove', e => {
    if (!dragging) return;
    state.graphOffsetX = ox + (e.clientX - startX);
    state.graphOffsetY = oy + (e.clientY - startY);
    applyTransform();
  });
  window.addEventListener('mouseup', () => { dragging = false; wrap.style.cursor = 'grab'; });

  wrap.addEventListener('wheel', e => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.08 : 0.08;
    state.graphScale = Math.min(2, Math.max(0.3, state.graphScale + delta));
    applyTransform();
  }, { passive: false });

  $('zoomIn').onclick    = () => { state.graphScale = Math.min(2, state.graphScale + 0.12); applyTransform(); };
  $('zoomOut').onclick   = () => { state.graphScale = Math.max(0.3, state.graphScale - 0.12); applyTransform(); };
  $('zoomReset').onclick = () => { state.graphScale = 1; state.graphOffsetX = 60; state.graphOffsetY = 40; applyTransform(); };
}

/* Node drag */
function initNodeDrag(el) {
  let dragging = false, ox = 0, oy = 0, mx = 0, my = 0;
  const header = qs('.node-header', el);
  header.style.cursor = 'move';

  header.addEventListener('mousedown', e => {
    if (e.target.closest('button, input, label')) return;
    dragging = true;
    ox = parseFloat(el.style.left) || 0;
    oy = parseFloat(el.style.top)  || 0;
    mx = e.clientX; my = e.clientY;
    e.stopPropagation();
  });
  window.addEventListener('mousemove', e => {
    if (!dragging) return;
    const dx = (e.clientX - mx) / state.graphScale;
    const dy = (e.clientY - my) / state.graphScale;
    el.style.left = (ox + dx) + 'px';
    el.style.top  = (oy + dy) + 'px';
    updateEdges();
  });
  window.addEventListener('mouseup', () => { dragging = false; });
}

/* ── Render node graph ─────────────────────── */
function renderGraph() {
  const canvas = $('graphCanvas');
  canvas.innerHTML = '';
  for (const def of NODE_DEFS) {
    const el = buildNodeEl(def);
    canvas.appendChild(el);
    initNodeDrag(el);

    // Auto toggle
    const autoCheck = $(`auto-${def.id}`);
    if (autoCheck) {
      autoCheck.checked = nodeStates[def.id].auto;
      autoCheck.addEventListener('change', () => { nodeStates[def.id].auto = autoCheck.checked; });
    }

    // Run button
    const runBtn = $(`run-${def.id}`);
    if (runBtn) runBtn.addEventListener('click', () => runNode(def.id));

    // Preview button
    const prevBtn = $(`prev-${def.id}`);
    if (prevBtn) prevBtn.addEventListener('click', () => openNodePreview(def.id));

    if (def.id === 'publish') {
      $('pubYt')?.addEventListener('change', e => { state.publishTargets.youtube = e.target.checked; });
      $('pubTt')?.addEventListener('change', e => { state.publishTargets.tiktok = e.target.checked; });
    }
  }
  updateEdges();
  applyTransform();
}

/* ═══════════════════════════════════════════════
   PIPELINE RUNNERS
   ═══════════════════════════════════════════════ */

function setProgress(show, percent = 0, msg = '') {
  const r = $('progressRibbon');
  if (!show) { r.classList.add('hidden'); return; }
  r.classList.remove('hidden');
  $('progBarFill').style.width = `${Math.min(100, Math.max(0, percent))}%`;
  $('progMessage').textContent = msg;
  $('progPct').textContent     = `${Math.round(percent)}%`;
}

async function watchJob(jobId, onProgress) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/jobs/${jobId}/events`);
    es.onmessage = ev => {
      const job = JSON.parse(ev.data);
      onProgress?.(job);
      if (job.status === 'completed') { es.close(); resolve(job.result); }
      else if (job.status === 'failed') { es.close(); reject(new Error(job.error || job.message || 'Job failed')); }
    };
    es.onerror = async () => {
      es.close();
      try {
        while (true) {
          const job = await api(`/api/jobs/${jobId}`);
          onProgress?.(job);
          if (job.status === 'completed') return resolve(job.result);
          if (job.status === 'failed')    return reject(new Error(job.error || 'Job failed'));
          await new Promise(r => setTimeout(r, 900));
        }
      } catch (e) { reject(e); }
    };
  });
}

/* Individual node runners */
async function runScriptNode() {
  const topic = $('topicInput').value.trim();
  if (!topic) throw new Error('من فضلك اكتب موضوع الفيديو أولاً');
  setNodeStatus('script', 'running');
  const data = await api('/api/script', { method: 'POST', body: JSON.stringify({ topic, extraNotes: '', durationSeconds: state.durationSeconds }) });
  state.script = data;
  setNodeStatus('script', 'done', `${data.segments?.length || 0} مشاهد · ${data.fullScript?.split(' ').length || 0} كلمة`);
  return data;
}

async function runVoiceoverNode() {
  if (!state.script?.fullScript) throw new Error('ولّد السكريبت أولاً');
  setNodeStatus('voiceover', 'running');
  const data = await api('/api/voiceover', { method: 'POST', body: JSON.stringify({ text: state.script.cleanNarrationText || state.script.fullScript }) });
  state.audioUrl = data.audioUrl;
  setNodeStatus('voiceover', 'done', `${data.durationSec?.toFixed(1) || '?'}s · ${(data.bytes/1024).toFixed(0)}KB`);
  return data;
}

async function runTimestampsNode() {
  if (!state.audioUrl) throw new Error('ولّد الصوت أولاً');
  setNodeStatus('timestamps', 'running');
  const data = await api('/api/timestamps', { method: 'POST', body: '{}' });
  state.timestamps = data;
  setNodeStatus('timestamps', 'done', `${data.wordCount || 0} كلمة موقّتة`);
  return data;
}

async function runScenesNode() {
  if (!state.script) throw new Error('ولّد السكريبت أولاً');
  setNodeStatus('scenes', 'running');
  const data = await api('/api/scenes', {
    method: 'POST',
    body: JSON.stringify({ topic: $('topicInput').value.trim() })
  });
  state.scenes    = data.scenes;
  state.renderUrl = data.renderUrl;
  setNodeStatus('scenes', 'done', `${data.scenes?.length || 0} مشاهد · ${data.durationSec?.toFixed(1) || '?'}s`);
  return data;
}

async function runRenderNode() {
  if (!state.scenes?.length) throw new Error('ولّد المشاهد أولاً');
  setNodeStatus('render', 'running');
  const { jobId } = await api('/api/render', { method: 'POST', body: '{}' });
  const result = await watchJob(jobId, job => {
    setProgress(true, job.percent || 0, job.message || '');
  });
  state.videoUrl = result.videoUrl;
  setNodeStatus('render', 'done', `final.mp4 · ${(result.bytes / (1024*1024)).toFixed(1)}MB`);
  return result;
}

async function ensurePublishMetadata() {
  if (state.publishMeta) return state.publishMeta;
  const topic = encodeURIComponent($('topicInput').value.trim());
  state.publishMeta = await api(`/api/publish/metadata?topic=${topic}`);
  return state.publishMeta;
}

async function runPublishNode() {
  if (!state.videoUrl) throw new Error('صيّر الفيديو النهائي أولاً');
  if (!state.publishTargets.youtube && !state.publishTargets.tiktok) {
    throw new Error('اختر منصة واحدة على الأقل (YouTube Shorts أو TikTok)');
  }
  const meta = await ensurePublishMetadata();
  setNodeStatus('publish', 'running');
  setProgress(true, 30, 'جاري رفع الفيديو إلى المنصات المختارة...');
  const res = await api('/api/publish', {
    method: 'POST',
    body: JSON.stringify({
      targets: state.publishTargets,
      topic: $('topicInput').value.trim(),
      title: meta.title,
      description: meta.description,
      tags: meta.tags
    })
  });
  state.publishResults = res.results;
  const summary = Object.entries(res.results || {})
    .map(([p, r]) => `${p === 'youtube' ? 'YT' : 'TT'}: ${r.ok ? '✓' : '✕'}`)
    .join(' · ');
  setNodeStatus('publish', res.ok ? 'done' : 'error', res.ok ? summary : '', res.ok ? '' : summary);
  setProgress(true, 100, res.ok ? 'تم النشر!' : 'فشل النشر');
  openNodePreview('publish');
  return res;
}

/* Route "run" per node */
const NODE_RUNNERS = {
  topic:      async () => { /* Just focus topic input */ $('topicInput').focus(); },
  script:     runScriptNode,
  voiceover:  runVoiceoverNode,
  timestamps: runTimestampsNode,
  scenes:     runScenesNode,
  render:     runRenderNode,
  publish:    runPublishNode
};

/* Check if we should auto-run next node */
async function maybeAutoRunNext(currentId) {
  const def = NODE_DEFS.find(d => d.id === currentId);
  if (!def) return;
  for (const nextId of def.outputs) {
    if (nodeStates[nextId].auto || state.globalAuto) {
      await runNode(nextId, true);
    }
  }
}

async function runNode(nodeId, fromAuto = false) {
  const runner = NODE_RUNNERS[nodeId];
  if (!runner) return;
  if (nodeId === 'topic') { $('topicInput').focus(); return; }

  showError('');
  try {
    setNodeStatus(nodeId, 'running');
    const result = await runner();
    if (nodeId !== 'render') {
      nodeStates[nodeId].result = result;
    }
    // After done: open preview for final nodes
    if (nodeId === 'render' || nodeId === 'scenes' || nodeId === 'publish') {
      openNodePreview(nodeId);
    }
    // Chain auto
    await maybeAutoRunNext(nodeId);
  } catch (err) {
    setNodeStatus(nodeId, 'error', '', err.message);
    showError(`خطأ في عقدة "${nodeId}": ${err.message}`);
  }
}

/* ── Full pipeline "Run All" ─────────────────── */
async function runAll() {
  const topic = $('topicInput').value.trim();
  if (!topic) return showError('من فضلك اكتب موضوع الفيديو أولاً');
  showError('');

  if (state.globalAuto) {
    // Fire-and-forget full pipeline via /api/generate (backend job)
    setProgress(true, 2, 'جاري تشغيل البايبلاين الكامل...');
    ['script','voiceover','timestamps','scenes','render'].forEach(id => setNodeStatus(id, 'idle'));
    try {
      const { jobId } = await api('/api/generate', {
        method: 'POST',
        body: JSON.stringify({ topic, extraNotes: '', durationSeconds: state.durationSeconds })
      });
      // Animate nodes as steps arrive
      const stepMap = { script:'script', voiceover:'voiceover', timestamps:'timestamps', scenes:'scenes', render:'render' };
      let lastStep = '';
      const result = await watchJob(jobId, job => {
        setProgress(true, job.percent || 0, job.message || '');
        if (job.step && job.step !== lastStep && stepMap[job.step]) {
          if (lastStep && stepMap[lastStep]) setNodeStatus(stepMap[lastStep], 'done');
          lastStep = job.step;
          setNodeStatus(stepMap[job.step], 'running');
        }
      });
      if (lastStep && stepMap[lastStep]) setNodeStatus(stepMap[lastStep], 'done');
      if (result?.script)    { state.script    = result.script;    setNodeStatus('script',     'done', `${result.script.segments?.length||0} مشاهد`); }
      if (result?.voiceover) { state.audioUrl  = result.voiceover.audioUrl; setNodeStatus('voiceover',  'done', `${result.voiceover.durationSec?.toFixed(1)||'?'}s`); }
      if (result?.timestamps){ state.timestamps= result.timestamps;setNodeStatus('timestamps', 'done', `${result.timestamps.wordCount||0} كلمة`); }
      if (result?.scenes)    { state.scenes    = result.scenes;    setNodeStatus('scenes',     'done', `${result.scenes.length||0} مشاهد`); }
      if (result?.render)    { state.videoUrl  = result.render.videoUrl; setNodeStatus('render', 'done', `final.mp4 · ${((result.render.bytes||0)/(1024*1024)).toFixed(1)}MB`); }
      if (result?.projectId) state.currentProjectId = result.projectId;
      state.publishMeta = null;
      setProgress(true, 100, 'تم إنتاج الريلز النهائي! 🎉');
      openNodePreview('render');
      await loadProjectsList();
      if (nodeStates.publish?.auto) {
        await runNode('publish', true);
      }
    } catch (err) {
      setProgress(false);
      showError(err.message);
    }
  } else {
    // Step-by-step approve mode: run each in sequence, stop after each for user to see
    const steps = ['script', 'voiceover', 'timestamps', 'scenes', 'render'];
    for (const step of steps) {
      setProgress(true, (steps.indexOf(step)+1)/steps.length * 90, `جاري تنفيذ: ${step}...`);
      await runNode(step);
      if (nodeStates[step].status === 'error') {
        setProgress(false);
        return;
      }
      // Brief pause to let user see the node result
      await new Promise(r => setTimeout(r, 300));
    }
    setProgress(true, 100, 'تم!');
  }
}

/* ═══════════════════════════════════════════════
   PREVIEW PANEL
   ═══════════════════════════════════════════════ */
function scaleLiveIframe() {
  const frame = qs('.phone-frame');
  const ifr   = $('liveFrame');
  if (!frame || !ifr) return;
  const scale = frame.clientWidth / 1080;
  ifr.style.transform = `scale(${scale})`;
}
window.addEventListener('resize', scaleLiveIframe);

function openPreviewPanel() {
  $('previewPanel').classList.remove('hidden');
  scaleLiveIframe();
}

function openNodePreview(nodeId) {
  openPreviewPanel();
  const videoEl = $('finalVideo');
  const ifrEl   = $('liveFrame');
  const ph      = $('previewPh');
  const dlBtn   = $('downloadBtn');
  const metaEl  = $('previewMeta');

  videoEl.classList.add('hidden');
  ifrEl.classList.add('hidden');
  ph.classList.add('hidden');

  if (nodeId === 'publish') {
    if (state.videoUrl) {
      state.previewTab = 'mp4';
      videoEl.src = `${state.videoUrl}?t=${Date.now()}`;
      videoEl.classList.remove('hidden');
      dlBtn.href = `${state.videoUrl}?t=${Date.now()}`;
      dlBtn.classList.remove('hidden');
    } else {
      ph.classList.remove('hidden');
    }
    $('previewTitle').textContent = 'النشر والمشاركة 🚀';
    ensurePublishMetadata().then(meta => {
      const resHtml = state.publishResults
        ? `<div class="publish-results">${Object.entries(state.publishResults).map(([k, r]) => `
            <div class="pub-res-item ${r.ok ? 'ok' : 'err'}">
              <b>${k === 'youtube' ? 'YouTube Shorts' : 'TikTok'}:</b> ${r.ok ? r.message : r.error}
              ${r.url ? ` — <a href="${r.url}" target="_blank">فتح الفيديو ↗</a>` : ''}
            </div>`).join('')}</div>`
        : '';
      metaEl.innerHTML = `
        <div class="publish-meta-editor">
          <label><b>عنوان النشر (SEO):</b><input id="pubMetaTitle" value="${(meta.title || '').replace(/"/g, '&quot;')}"/></label>
          <label><b>الوصف والهاشتاجات (#Shorts #fyp):</b><textarea id="pubMetaDesc" rows="4">${meta.description || ''}</textarea></label>
          <button type="button" id="pubNowInlineBtn" class="btn btn-primary">🚀 نشر الآن</button>
          ${resHtml}
        </div>`;
      $('pubMetaTitle').oninput = e => { state.publishMeta.title = e.target.value; };
      $('pubMetaDesc').oninput  = e => { state.publishMeta.description = e.target.value; };
      $('pubNowInlineBtn').onclick = () => runNode('publish');
    });
  } else if (nodeId === 'render' && state.videoUrl) {
    state.previewTab = 'mp4';
    videoEl.src = `${state.videoUrl}?t=${Date.now()}`;
    videoEl.classList.remove('hidden');
    dlBtn.href = `${state.videoUrl}?t=${Date.now()}`;
    dlBtn.classList.remove('hidden');
    metaEl.innerHTML = `<strong>الفيديو النهائي</strong><br/>1080 × 1920 · H.264 · 30fps`;
    $('previewTitle').textContent = 'الفيديو النهائي 🎉';
  } else if ((nodeId === 'scenes' || nodeId === 'render') && state.renderUrl) {
    state.previewTab = 'live';
    ifrEl.src = `${state.renderUrl}?t=${Date.now()}`;
    ifrEl.classList.remove('hidden');
    scaleLiveIframe();
    metaEl.innerHTML = `<strong>معاينة HTML الحية</strong><br/>مشاهد ${state.scenes?.length || 0} مزامنة`;
    $('previewTitle').textContent = 'HTML الحي 🎞';
  } else if (nodeId === 'voiceover' && state.audioUrl) {
    metaEl.innerHTML = `<strong>الصوت</strong><br/><audio controls src="${state.audioUrl}?t=${Date.now()}" style="width:100%;margin-top:8px"></audio>`;
    ph.classList.add('hidden');
    // show placeholder frame with audio
    ph.innerHTML = '';
    videoEl.classList.add('hidden');
    ifrEl.classList.add('hidden');
  } else if (nodeId === 'script' && state.script) {
    metaEl.innerHTML = `<strong>${state.script.title || ''}</strong><br/><br/>
      <em style="color:var(--accent)">${state.script.hook || ''}</em><br/><br/>
      ${(state.script.segments || []).map((s,i) => `<b>${i+1}. ${s.headline}</b><br/>${s.narration}`).join('<br/><br/>')}`;
    ph.classList.add('hidden');
    $('previewTitle').textContent = 'السكريبت ✍';
  } else {
    ph.classList.remove('hidden');
  }

  updatePreviewTabs();
}

function updatePreviewTabs() {
  $('tabMp4').classList.toggle('active', state.previewTab === 'mp4');
  $('tabLive').classList.toggle('active', state.previewTab === 'live');
}

/* ═══════════════════════════════════════════════
   SETTINGS MODAL
   ═══════════════════════════════════════════════ */
async function loadSettingsIntoModal() {
  const s = await api('/api/settings');
  state.settings = s;
  $('llmBaseUrl').value   = s.llm?.baseUrl  || 'http://127.0.0.1:31415/v1';
  $('llmApiKey').value    = s.llm?.apiKey   || '';
  $('llmModel').value     = s.llm?.model    || 'auto';
  $('elApiKey').value     = s.elevenlabs?.apiKey    || '';
  $('elModelId').value    = s.elevenlabs?.modelId   || 'eleven_multilingual_v2';
  $('elSpeed').value      = s.elevenlabs?.speed     ?? 1.05;
  $('elSpeedVal').textContent = $('elSpeed').value;
  $('elStability').value  = s.elevenlabs?.stability ?? 0.45;
  $('elStabilityVal').textContent = $('elStability').value;
  if (s.elevenlabs?.voiceId) {
    const sel = $('elVoiceSelect');
    if (![...sel.options].some(o => o.value === s.elevenlabs.voiceId)) {
      const opt = document.createElement('option');
      opt.value = s.elevenlabs.voiceId;
      opt.textContent = s.elevenlabs.voiceName || s.elevenlabs.voiceId;
      sel.appendChild(opt);
    }
    sel.value = s.elevenlabs.voiceId;
  }
  $('dgApiKey').value    = s.deepgram?.apiKey   || '';
  $('dgModel').value     = s.deepgram?.model    || 'nova-3';
  $('dgLanguage').value  = s.deepgram?.language || 'ar';
  $('renderFps').value   = String(s.render?.fps || 30);

  // Theme
  const themeMode = s.theme?.mode || 'dark';
  document.querySelectorAll('input[name="themeMode"]').forEach(r => r.checked = (r.value === themeMode));
  $('colorAccent').value      = $('colorAccentHex').value      = s.theme?.accent    || '#E05A47';
  $('colorSecondary').value   = $('colorSecondaryHex').value   = s.theme?.secondary || '#3B82F6';
  $('colorBg').value          = $('colorBgHex').value          = s.theme?.bg        || '#0F172A';
  $('colorSurface').value     = $('colorSurfaceHex').value     = s.theme?.surface   || '#1E293B';

  // YouTube
  $('ytClientId').value     = s.youtube?.clientId || '';
  $('ytClientSecret').value = s.youtube?.clientSecret || '';
  $('ytPrivacy').value      = s.youtube?.defaultPrivacy || 'private';
  const ytBox = $('ytAccountBox');
  if (s.youtube?.refreshToken || s.youtube?.accessToken) {
    ytBox.classList.remove('hidden');
    ytBox.innerHTML = `
      ${s.youtube.channelAvatar ? `<img src="${s.youtube.channelAvatar}" alt=""/>` : ''}
      <div class="oauth-account-info"><strong>متصل ✓</strong><span>${s.youtube.channelTitle || 'قناة يوتيوب'}</span></div>
      <button type="button" id="ytDisconnectBtn" class="btn btn-sm">فصل</button>`;
    $('ytDisconnectBtn').onclick = async () => {
      await api('/api/oauth/youtube/disconnect', { method: 'POST', body: '{}' });
      await loadSettingsIntoModal();
    };
  } else {
    ytBox.classList.add('hidden');
    ytBox.innerHTML = '';
  }

  // TikTok
  $('ttClientKey').value    = s.tiktok?.clientKey || '';
  $('ttClientSecret').value = s.tiktok?.clientSecret || '';
  $('ttPrivacy').value      = s.tiktok?.defaultPrivacy || 'SELF_ONLY';
  const ttBox = $('ttAccountBox');
  if (s.tiktok?.accessToken || s.tiktok?.refreshToken) {
    ttBox.classList.remove('hidden');
    ttBox.innerHTML = `
      ${s.tiktok.avatarUrl ? `<img src="${s.tiktok.avatarUrl}" alt=""/>` : ''}
      <div class="oauth-account-info"><strong>متصل ✓</strong><span>${s.tiktok.username ? '@' + s.tiktok.username : (s.tiktok.displayName || 'حساب تيك توك')}</span></div>
      <button type="button" id="ttDisconnectBtn" class="btn btn-sm">فصل</button>`;
    $('ttDisconnectBtn').onclick = async () => {
      await api('/api/oauth/tiktok/disconnect', { method: 'POST', body: '{}' });
      await loadSettingsIntoModal();
    };
  } else {
    ttBox.classList.add('hidden');
    ttBox.innerHTML = '';
  }

  applyTheme(s.theme || {});
}

function applyTheme(theme) {
  const r = document.documentElement.style;
  if (theme.bg)      { r.setProperty('--bg', theme.bg); }
  if (theme.surface) { r.setProperty('--surface', theme.surface); }
  if (theme.accent)  { r.setProperty('--accent', theme.accent); r.setProperty('--accent-glow', hexToRgba(theme.accent, 0.35)); }
  if (theme.secondary){ r.setProperty('--secondary', theme.secondary); r.setProperty('--secondary-glow', hexToRgba(theme.secondary, 0.3)); }
  if (theme.text)    { r.setProperty('--text', theme.text); }

  if (theme.mode === 'light') {
    r.setProperty('--bg',       theme.bg        || '#F5F0E6');
    r.setProperty('--surface',  theme.surface   || '#FFFDF8');
    r.setProperty('--surface-2','#EDE8DC');
    r.setProperty('--surface-3','#D8D2C5');
    r.setProperty('--border',   'rgba(0,0,0,0.09)');
    r.setProperty('--border-hover','rgba(0,0,0,0.18)');
    r.setProperty('--text',     theme.text      || '#1E293B');
    r.setProperty('--muted',    '#64748B');
  }
}

function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1,3),16);
  const g = parseInt(hex.slice(3,5),16);
  const b = parseInt(hex.slice(5,7),16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/* ═══════════════════════════════════════════════
   PROJECTS SIDEBAR
   ═══════════════════════════════════════════════ */
async function loadProjectsList() {
  const projects = await api('/api/projects');
  const list = $('projectsList');
  if (!projects.length) {
    list.innerHTML = '<div class="sb-empty">لا توجد مشاريع محفوظة بعد</div>';
    return;
  }
  list.innerHTML = projects.map(p => `
    <div class="proj-item ${p.id === state.currentProjectId ? 'active' : ''}" data-pid="${p.id}">
      <div class="proj-icon">🎬</div>
      <div class="proj-info">
        <div class="proj-title">${p.title || p.topic || 'مشروع'}</div>
        <div class="proj-date">${new Date(p.createdAt).toLocaleDateString('ar-EG')}</div>
      </div>
      <button class="proj-del icon-btn" data-del="${p.id}" title="حذف">✕</button>
    </div>`).join('');

  list.querySelectorAll('.proj-item').forEach(el => {
    el.addEventListener('click', async e => {
      if (e.target.closest('[data-del]')) return;
      const pid = el.dataset.pid;
      try {
        const { meta, script } = await api(`/api/projects/${pid}/load`, { method: 'POST', body: '{}' });
        state.script          = script;
        state.currentProjectId= pid;
        state.audioUrl = meta.hasAudio  ? `/api/projects/${pid}/audio.mp3`  : null;
        state.videoUrl = meta.hasVideo  ? `/api/projects/${pid}/final.mp4`  : null;
        state.renderUrl= meta.hasRender ? `/api/projects/${pid}/render.html`: null;
        if (script?.topic) $('topicInput').value = script.topic || script.title || '';
        if (meta.hasVideo)  { setNodeStatus('render',     'done', 'مشروع محمّل'); }
        if (meta.hasAudio)  { setNodeStatus('voiceover',  'done', ''); }
        if (meta.hasRender) { setNodeStatus('scenes',     'done', ''); }
        if (script)         { setNodeStatus('script',     'done', `${script.segments?.length||0} مشاهد`); }
        await loadProjectsList();
        if (state.videoUrl || state.renderUrl) openNodePreview('render');
        showError('');
      } catch(err) { showError('فشل تحميل المشروع: ' + err.message); }
    });
  });

  list.querySelectorAll('[data-del]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const pid = btn.dataset.del;
      await api(`/api/projects/${pid}`, { method: 'DELETE' });
      await loadProjectsList();
    });
  });
}

/* ═══════════════════════════════════════════════
   HEALTH CHECK
   ═══════════════════════════════════════════════ */
async function refreshHealth() {
  try {
    const h = await api('/api/health');
    const ff = h.tools?.ffmpeg?.ok;
    const pw = h.tools?.playwright?.ok;
    $('envBadges').innerHTML = `
      <span class="badge ${ff ? 'badge-ok' : 'badge-warn'}">FFmpeg${ff?'✓':'✕'}</span>
      <span class="badge ${pw ? 'badge-ok' : 'badge-warn'}">Chrome${pw?'✓':'✕'}</span>`;
  } catch {
    $('envBadges').innerHTML = '<span class="badge badge-warn">لا يوجد اتصال</span>';
  }
}

/* ═══════════════════════════════════════════════
   RESTORE PROJECT STATE ON LOAD
   ═══════════════════════════════════════════════ */
async function restoreProjectState() {
  try {
    const proj = await api('/api/project');
    if (proj.script) {
      state.script = proj.script;
      if (proj.script.topic) $('topicInput').value = proj.script.topic;
      setNodeStatus('script', 'done', `${proj.script.segments?.length||0} مشاهد`);
    }
    if (proj.audioUrl) { state.audioUrl = proj.audioUrl; setNodeStatus('voiceover', 'done', `${proj.audioDurationSec?.toFixed(1)||'?'}s`); }
    if (proj.timestamps) { state.timestamps = proj.timestamps; setNodeStatus('timestamps', 'done', `${proj.timestamps.wordCount||0} كلمة`); }
    if (proj.scenes) { state.scenes = proj.scenes; setNodeStatus('scenes', 'done', `${proj.scenes.length} مشاهد`); }
    if (proj.renderUrl) { state.renderUrl = proj.renderUrl; }
    if (proj.videoUrl) { state.videoUrl = proj.videoUrl; setNodeStatus('render', 'done', 'final.mp4'); }
  } catch {}
}

/* ═══════════════════════════════════════════════
   EVENT WIRING
   ═══════════════════════════════════════════════ */
function wireEvents() {
  /* Sidebar toggle */
  $('sidebarToggle').onclick = () => {
    document.getElementById('sidebar').classList.toggle('collapsed');
  };

  /* Sample chips */
  $('sampleChips').addEventListener('click', e => {
    const c = e.target.closest('.chip');
    if (c) $('topicInput').value = c.dataset.t || '';
  });

  /* Duration pills */
  $('durationPills')?.addEventListener('click', e => {
    const p = e.target.closest('.dur-pill');
    if (!p) return;
    state.durationSeconds = Number(p.dataset.dur) || 30;
    document.querySelectorAll('#durationPills .dur-pill').forEach(b => b.classList.remove('active'));
    p.classList.add('active');
  });

  /* Global auto toggle */
  $('globalAutoToggle').addEventListener('change', e => {
    state.globalAuto = e.target.checked;
    $('globalModeLabel').textContent = state.globalAuto ? 'تلقائي كامل' : 'موافقة على كل خطوة';
  });

  /* Run all */
  $('runAllBtn').onclick = runAll;

  /* Save project */
  $('saveProjectBtn').onclick = async () => {
    const id = state.currentProjectId || `proj_${Date.now()}`;
    state.currentProjectId = id;
    await api('/api/projects/save', {
      method: 'POST',
      body: JSON.stringify({ id, topic: $('topicInput').value.trim(), script: state.script })
    });
    await loadProjectsList();
  };

  /* New project */
  $('newProjectBtn').onclick = () => {
    state.script = null; state.audioUrl = null; state.videoUrl = null;
    state.renderUrl = null; state.timestamps = null; state.scenes = null;
    state.currentProjectId = null;
    $('topicInput').value = '';
    NODE_DEFS.forEach(d => setNodeStatus(d.id, 'idle'));
    $('previewPanel').classList.add('hidden');
    showError('');
  };

  /* Progress close */
  $('progClose').onclick = () => setProgress(false);

  /* Preview close */
  $('closePreview').onclick = () => $('previewPanel').classList.add('hidden');

  /* Preview tabs */
  $('tabMp4').onclick = () => {
    state.previewTab = 'mp4';
    if (state.videoUrl) {
      $('finalVideo').src = `${state.videoUrl}?t=${Date.now()}`;
      $('finalVideo').classList.remove('hidden');
      $('liveFrame').classList.add('hidden');
    }
    updatePreviewTabs();
  };
  $('tabLive').onclick = () => {
    state.previewTab = 'live';
    if (state.renderUrl) {
      $('liveFrame').src = `${state.renderUrl}?t=${Date.now()}`;
      $('liveFrame').classList.remove('hidden');
      $('finalVideo').classList.add('hidden');
      scaleLiveIframe();
    }
    updatePreviewTabs();
  };

  /* Settings modal */
  $('openSettingsBtn').onclick = async () => {
    $('settingsStatus').textContent = '';
    await loadSettingsIntoModal();
    openModal('settingsModal');
  };

  /* Settings tabs */
  document.querySelectorAll('.stab').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.stab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.stab-panel').forEach(p => p.classList.add('hidden'));
      btn.classList.add('active');
      document.querySelector(`.stab-panel[data-panel="${btn.dataset.tab}"]`).classList.remove('hidden');
    };
  });

  /* Range sliders */
  $('elSpeed').oninput    = e => $('elSpeedVal').textContent    = e.target.value;
  $('elStability').oninput= e => $('elStabilityVal').textContent= e.target.value;

  /* Color pickers sync */
  [['colorAccent','colorAccentHex'],['colorSecondary','colorSecondaryHex'],['colorBg','colorBgHex'],['colorSurface','colorSurfaceHex']].forEach(([pick, hex]) => {
    $(pick).oninput  = e => { $(hex).value  = e.target.value; };
    $(hex).oninput   = e => { $(pick).value = e.target.value; };
  });

  /* Reset theme */
  $('resetThemeBtn').onclick = () => {
    const dark = { accent:'#E05A47', secondary:'#3B82F6', bg:'#0F172A', surface:'#1E293B' };
    $('colorAccent').value      = $('colorAccentHex').value      = dark.accent;
    $('colorSecondary').value   = $('colorSecondaryHex').value   = dark.secondary;
    $('colorBg').value          = $('colorBgHex').value          = dark.bg;
    $('colorSurface').value     = $('colorSurfaceHex').value     = dark.surface;
    document.querySelectorAll('input[name="themeMode"]').forEach(r => r.checked = r.value === 'dark');
  };

  /* Load voices */
  $('loadVoicesBtn').onclick = async () => {
    const btn = $('loadVoicesBtn');
    btn.disabled = true;
    try {
      const { voices } = await api('/api/voices', { method: 'POST', body: JSON.stringify({ apiKey: $('elApiKey').value.trim() }) });
      const sel = $('elVoiceSelect');
      const prev = sel.value;
      sel.innerHTML = '';
      for (const v of voices) {
        const opt = document.createElement('option');
        opt.value = v.voice_id; opt.dataset.name = v.name;
        const accent = v.labels?.accent ? ` — ${v.labels.accent}` : '';
        opt.textContent = `${v.name} (${v.category}${accent})`;
        sel.appendChild(opt);
      }
      if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
      $('settingsStatus').textContent = `✓ ${voices.length} صوت`;
    } catch(err) { $('settingsStatus').textContent = 'خطأ: ' + err.message; }
    finally { btn.disabled = false; }
  };

  /* Settings save */
  $('settingsForm').onsubmit = async e => {
    e.preventDefault();
    const sel = $('elVoiceSelect');
    const selOpt = sel.options[sel.selectedIndex];
    const themeMode = document.querySelector('input[name="themeMode"]:checked')?.value || 'dark';
    const payload = {
      llm: { baseUrl: $('llmBaseUrl').value.trim(), apiKey: $('llmApiKey').value.trim(), model: $('llmModel').value.trim() || 'auto' },
      elevenlabs: { apiKey: $('elApiKey').value.trim(), voiceId: sel.value, voiceName: selOpt?.dataset?.name || '', modelId: $('elModelId').value.trim() || 'eleven_multilingual_v2', speed: Number($('elSpeed').value), stability: Number($('elStability').value) },
      deepgram: { apiKey: $('dgApiKey').value.trim(), model: $('dgModel').value.trim() || 'nova-3', language: $('dgLanguage').value.trim() || 'ar' },
      render: { fps: Number($('renderFps').value) || 30 },
      theme: {
        mode: themeMode,
        accent:    $('colorAccent').value,
        secondary: $('colorSecondary').value,
        bg:        themeMode === 'light' ? ($('colorBg').value || '#F5F0E6') : $('colorBg').value,
        surface:   themeMode === 'light' ? ($('colorSurface').value || '#FFFDF8') : $('colorSurface').value,
        text:      themeMode === 'light' ? '#1E293B' : '#F1F5F9'
      },
      youtube: {
        clientId: $('ytClientId').value.trim(),
        clientSecret: $('ytClientSecret').value.trim(),
        defaultPrivacy: $('ytPrivacy').value
      },
      tiktok: {
        clientKey: $('ttClientKey').value.trim(),
        clientSecret: $('ttClientSecret').value.trim(),
        defaultPrivacy: $('ttPrivacy').value
      }
    };
    try {
      state.settings = await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
      applyTheme(state.settings.theme);
      $('settingsStatus').textContent = 'تم الحفظ ✓';
      setTimeout(() => closeModal('settingsModal'), 500);
    } catch(err) { $('settingsStatus').textContent = 'فشل الحفظ: ' + err.message; }
  };

  /* Style guide modal */
  $('openStyleBtn').onclick = async () => {
    const data = await api('/api/style-reference');
    $('styleContent').textContent = data.markdown || '';
    openModal('styleModal');
  };

  /* OAuth Connect buttons */
  async function startOAuth(platform) {
    try {
      const payload = {
        youtube: {
          clientId: $('ytClientId').value.trim(),
          clientSecret: $('ytClientSecret').value.trim(),
          defaultPrivacy: $('ytPrivacy').value
        },
        tiktok: {
          clientKey: $('ttClientKey').value.trim(),
          clientSecret: $('ttClientSecret').value.trim(),
          defaultPrivacy: $('ttPrivacy').value
        }
      };
      state.settings = await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
      const { url } = await api(`/api/oauth/${platform}/url`);
      window.open(url, `oauth_${platform}`, 'width=540,height=680');
    } catch (err) {
      $('settingsStatus').textContent = 'خطأ: ' + err.message;
    }
  }
  $('ytConnectBtn').onclick = () => startOAuth('youtube');
  $('ttConnectBtn').onclick = () => startOAuth('tiktok');

  window.addEventListener('message', async ev => {
    if (ev.data?.type === 'oauth-connected') {
      await loadSettingsIntoModal();
      $('settingsStatus').textContent = ev.data.ok ? 'تم ربط الحساب بنجاح ✓' : 'فشل ربط الحساب';
    }
  });

  /* Modal close (backdrop + ✕ buttons) */
  document.querySelectorAll('[data-close]').forEach(el => {
    el.onclick = () => closeModal(el.dataset.close);
  });
}

function openModal(id)  { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }

/* ═══════════════════════════════════════════════
   BOOT
   ═══════════════════════════════════════════════ */
renderGraph();
initCanvasPan();
state.graphOffsetX = 60; state.graphOffsetY = 80;
applyTransform();
wireEvents();

await Promise.all([
  refreshHealth(),
  loadSettingsIntoModal(),
  loadProjectsList(),
  restoreProjectState()
]);
