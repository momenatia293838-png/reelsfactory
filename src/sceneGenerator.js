import fs from 'node:fs/promises';
import path from 'node:path';
import { OUTPUT_DIR, ensureDirs } from './config.js';
import { generateStructuredScenesPlan } from './llm.js';

function normalizeArabic(str) {
  return (str || '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, '').trim().toLowerCase();
}

/**
 * Strictly sanitize plain-text fields before injecting into fixed templates.
 * Removes code characters, JSON/HTML fragments, and English reasoning sentences (>3 words).
 */
const DEFAULT_TOPIC_TAGS = ['حقيقة صادمة', 'السر العلمي', 'السبب الحقيقي', 'التفسير العلمي', 'الخلاصة'];

function pickTopicTag(index, total) {
  if (index === 0) return 'حقيقة صادمة';
  if (total > 1 && index === total - 1) return 'الخلاصة';
  return DEFAULT_TOPIC_TAGS[index % DEFAULT_TOPIC_TAGS.length];
}

export function sanitizePlainField(str, maxWords = 6, { arabicOnly = false, stripStepCounter = false } = {}) {
  let clean = String(str || '')
    .replace(/\{\s*"html"\s*:\s*"?/gi, '')
    .replace(/\\n|\\r|\\t/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[{}\[\]`;\\<>"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return '';

  if (stripStepCounter) {
    clean = clean
      .replace(/(?:الخطوة|خطوة|Step)\s*\d+(?:\s*(?:من|of)\s*\d+)?/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (arabicOnly) {
    // Strip ALL Latin/English words & Franco-Arabic transliterations
    clean = clean
      .replace(/\b[A-Za-z]+\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  } else {
    // Remove runs of 3+ ASCII English words (e.g. "Thinking Process: Let us...", "Here is the...")
    clean = clean
      .replace(/\b[A-Za-z]{2,}(?:[\s:.,'"-]+(?=[A-Za-z])[A-Za-z]{2,}){2,}[\s:.,!?-]*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (!clean) return '';

  const words = clean.split(/\s+/).filter(Boolean);
  if (maxWords > 0 && words.length > maxWords) {
    return words.slice(0, maxWords).join(' ');
  }
  return clean;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function alignSegmentsToWords(segments, words, totalDurationSec) {
  const segs = (segments || []).map((seg, i) => ({
    id: seg.id || i + 1,
    role: seg.role || (i === 0 ? 'hook' : 'body'),
    headline: sanitizePlainField(seg.headline, 5, { arabicOnly: true }) || 'معلومة علمية',
    cardLabel: sanitizePlainField(seg.cardLabel || '', 5, { arabicOnly: true }),
    narration: seg.narration || '',
    iconQuery: seg.iconQuery || 'atom',
    keyStat: sanitizePlainField(seg.keyStat || '', 3),
    accentColor: /^#[0-9a-fA-F]{3,8}$/.test(seg.accentColor || '') ? seg.accentColor : ['#E05A47', '#3B82F6', '#10B981', '#F59E0B', '#8B5CF6'][i % 5]
  }));
  if (!segs.length) return [];

  const duration = Math.max(Number(totalDurationSec) || 0, words?.length ? words[words.length - 1].end + 0.3 : 12);

  if (!Array.isArray(words) || words.length < segs.length) {
    const weights = segs.map(s => Math.max(1, s.narration.length));
    const sum = weights.reduce((a, b) => a + b, 0);
    let cursor = 0;
    return segs.map((seg, idx) => {
      const len = (weights[idx] / sum) * duration;
      const start = Number(cursor.toFixed(3));
      cursor += len;
      const end = idx === segs.length - 1 ? Number(duration.toFixed(3)) : Number(cursor.toFixed(3));
      return { ...seg, start, end };
    });
  }

  const segWordArrays = segs.map(s => normalizeArabic(s.narration).split(/\s+/).filter(Boolean));
  const totalSegWords = segWordArrays.reduce((sum, arr) => sum + Math.max(1, arr.length), 0);
  let wordCursor = 0;
  const aligned = [];

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const start = i === 0 ? 0 : aligned[i - 1].end;
    if (i === segs.length - 1) {
      aligned.push({ ...seg, start: Number(start.toFixed(3)), end: Number(duration.toFixed(3)) });
      break;
    }

    const expectedCount = Math.max(1, Math.round((Math.max(1, segWordArrays[i].length) / totalSegWords) * words.length));
    let targetEndIdx = Math.min(words.length - (segs.length - i), wordCursor + expectedCount - 1);
    targetEndIdx = Math.max(wordCursor, targetEndIdx);

    const lastExpectedWord = segWordArrays[i][segWordArrays[i].length - 1];
    if (lastExpectedWord) {
      const ws = Math.max(wordCursor, targetEndIdx - 3);
      const we = Math.min(words.length - (segs.length - i), targetEndIdx + 3);
      for (let k = ws; k <= we; k++) {
        const wn = normalizeArabic(words[k].rawWord || words[k].word);
        if (wn && (wn === lastExpectedWord || wn.includes(lastExpectedWord) || lastExpectedWord.includes(wn))) {
          targetEndIdx = k;
          break;
        }
      }
    }

    const endWord = words[targetEndIdx], nextWord = words[targetEndIdx + 1];
    const end = nextWord ? (endWord.end + nextWord.start) / 2 : Math.min(duration, endWord.end + 0.15);
    wordCursor = targetEndIdx + 1;
    aligned.push({ ...seg, start: Number(start.toFixed(3)), end: Number(Math.max(start + 0.6, end).toFixed(3)) });
  }
  return aligned;
}

function buildBuiltinFallbackSvg(accent = '#E05A47', size = 280) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${accent}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="display:block;width:${size}px;height:${size}px;">
  <circle cx="12" cy="12" r="3" fill="${accent}" fill-opacity="0.25"/>
  <ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(30 12 12)"/>
  <ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(-30 12 12)"/>
  <ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(90 12 12)"/>
</svg>`;
}

function normalizeInlineSvg(svgText, accent, size = 280) {
  if (!svgText || !svgText.includes('<svg')) return buildBuiltinFallbackSvg(accent, size);
  let clean = svgText.replace(/<\?xml[\s\S]*?\?>/gi, '').trim();
  clean = clean.replace(/<svg\b([^>]*)>/i, (_, attrs) => {
    const cleanedAttrs = attrs.replace(/\s(width|height|style)=["'][^"']*["']/gi, '').trim();
    return `<svg ${cleanedAttrs} width="${size}" height="${size}" style="display:block;width:${size}px;height:${size}px;">`;
  });
  return clean;
}

export async function fetchInlineIconSvg(iconQuery, accent = '#E05A47', size = 280) {
  const raw = String(iconQuery || 'atom').trim().toLowerCase();
  const slug = raw.replace(/[^a-z0-9:-]/g, '-').replace(/^-+|-+$/g, '') || 'atom';
  const colorParam = encodeURIComponent(accent);

  const tryFetchSvg = async (url) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      const text = await res.text();
      return text.includes('<svg') ? normalizeInlineSvg(text, accent, size) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  if (slug.includes(':')) {
    const [prefix, name] = slug.split(':');
    const direct = await tryFetchSvg(`https://api.iconify.design/${prefix}/${name}.svg?color=${colorParam}&width=${size}&height=${size}`);
    if (direct) return direct;
  } else {
    const directMdi = await tryFetchSvg(`https://api.iconify.design/mdi/${slug}.svg?color=${colorParam}&width=${size}&height=${size}`);
    if (directMdi) return directMdi;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const searchRes = await fetch(`https://api.iconify.design/search?query=${encodeURIComponent(raw)}&limit=1`, { signal: controller.signal });
    if (searchRes.ok) {
      const data = await searchRes.json();
      const first = data?.icons?.[0];
      if (first && first.includes(':')) {
        const [prefix, name] = first.split(':');
        const found = await tryFetchSvg(`https://api.iconify.design/${prefix}/${name}.svg?color=${colorParam}&width=${size}&height=${size}`);
        if (found) return found;
      }
    }
  } catch {
  } finally {
    clearTimeout(timer);
  }

  return buildBuiltinFallbackSvg(accent, size);
}

/* ══════════════════════════════════════════════════════════════
   3 DETERMINISTIC RTL FLEXBOX TEMPLATES (Zero LLM HTML)
   1. hero_stat     2. icon_focus     3. progress_card
   ══════════════════════════════════════════════════════════════ */

export function renderTemplateSceneHtml({
  template = 'hero_stat',
  badge = '',
  headline = '',
  statValue = '',
  cardLabel = '',
  accent = '#E05A47',
  theme = {},
  inlineIconSvg = '',
  index = 0,
  total = 5
}) {
  const secondary = theme.secondary || '#3B82F6';
  const bg        = theme.bg        || '#0F172A';
  const surface   = theme.surface   || '#1E293B';
  const textColor = theme.text      || '#F1F5F9';

  const safeBadge     = escapeHtml(sanitizePlainField(badge, 4, { arabicOnly: true, stripStepCounter: true }));
  const safeHeadline  = escapeHtml(sanitizePlainField(headline, 6, { arabicOnly: true })  || 'معلومة علمية');
  const safeStatValue = escapeHtml(sanitizePlainField(statValue, 3, { arabicOnly: true }) || '');
  const safeCardLabel = escapeHtml(sanitizePlainField(cardLabel, 5, { arabicOnly: true }) || '');
  const iconMarkup    = inlineIconSvg || buildBuiltinFallbackSvg(accent, 280);

  const chosen = ['hero_stat', 'icon_focus', 'progress_card'].includes(template)
    ? template
    : ['hero_stat', 'icon_focus', 'progress_card'][index % 3];

  const baseCss = `
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{
      width:1080px;height:1920px;overflow:hidden;
      background:${bg};color:${textColor};
      font-family:'IBM Plex Sans Arabic',sans-serif;
      direction:rtl;text-align:center;
    }
    .scene{
      position:relative;width:1080px;height:1920px;
      display:flex;flex-direction:column;align-items:center;justify-content:center;
      gap:28px;padding:160px 72px 380px;overflow:hidden;
      direction:rtl;text-align:center;
    }
    .grid-bg{
      position:absolute;inset:0;z-index:0;pointer-events:none;
      background-image:linear-gradient(${surface}55 1px,transparent 1px),linear-gradient(90deg,${surface}55 1px,transparent 1px);
      background-size:80px 80px;opacity:0.45;
    }
    .deco-ring{
      position:absolute;z-index:0;pointer-events:none;border-radius:50%;
      border:2px dashed ${accent}33;top:50%;left:50%;
    }
    .badge{
      position:relative;z-index:2;
      padding:12px 30px;border-radius:999px;
      background:${accent}22;border:2px solid ${accent}66;
      color:${accent};font-size:30px;font-weight:700;
      display:inline-flex;align-items:center;justify-content:center;
    }
    .headline{
      position:relative;z-index:2;
      font-size:${index === 0 ? '74' : '64'}px;font-weight:800;line-height:1.3;
      color:${textColor};max-width:920px;
      direction:rtl;text-align:center;
    }
    .icon-stage{
      position:relative;z-index:2;
      width:320px;height:320px;
      display:flex;align-items:center;justify-content:center;
      filter:drop-shadow(0 0 36px ${accent}66);
    }
    .stat-card{
      position:relative;z-index:2;width:100%;max-width:860px;
      padding:28px 44px;border-radius:28px;
      background:${surface};border:2px solid ${accent}44;
      display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;
      direction:rtl;text-align:center;
    }
    .stat-value{
      width:100%;font-size:62px;font-weight:800;color:${accent};
      direction:rtl;text-align:center;line-height:1.15;
    }
    .stat-desc{
      width:100%;font-size:clamp(32px,3.5vw,44px);font-weight:600;
      color:${textColor}ee;line-height:1.4;
      direction:rtl;text-align:center;
    }
    .focus-pill{
      position:relative;z-index:2;
      padding:18px 40px;border-radius:22px;
      background:${surface};border:2px solid ${secondary}55;
      font-size:clamp(32px,3.5vw,44px);font-weight:700;color:${textColor};
      direction:rtl;text-align:center;
    }
    .meter-track{
      width:100%;height:22px;border-radius:999px;
      background:${bg};border:1.5px solid ${accent}44;overflow:hidden;
    }
    .meter-fill{
      width:25%;height:100%;border-radius:999px;
      background:linear-gradient(90deg,${accent},${secondary});
    }
  `;

  let bodyInner = '';
  const badgeHtml = safeBadge ? `<div class="badge" id="badge">${safeBadge}</div>` : '';
  if (chosen === 'icon_focus') {
    bodyInner = `
      ${badgeHtml}
      <h1 class="headline" id="hl">${safeHeadline}</h1>
      <div class="icon-stage" id="icon">${iconMarkup}</div>
      ${(safeStatValue || safeCardLabel) ? `<div class="focus-pill" id="card">${[safeStatValue, safeCardLabel].filter(Boolean).join(' • ')}</div>` : ''}
    `;
  } else if (chosen === 'progress_card') {
    bodyInner = `
      ${badgeHtml}
      <h1 class="headline" id="hl">${safeHeadline}</h1>
      <div class="icon-stage" id="icon">${iconMarkup}</div>
      <div class="stat-card" id="card">
        ${safeStatValue ? `<div class="stat-value">${safeStatValue}</div>` : ''}
        <div class="meter-track"><div class="meter-fill" id="meterFill"></div></div>
        ${safeCardLabel ? `<div class="stat-desc">${safeCardLabel}</div>` : ''}
      </div>
    `;
  } else {
    // hero_stat (default)
    bodyInner = `
      ${badgeHtml}
      <h1 class="headline" id="hl">${safeHeadline}</h1>
      <div class="icon-stage" id="icon">${iconMarkup}</div>
      ${(safeStatValue || safeCardLabel) ? `<div class="stat-card" id="card">
        ${safeStatValue ? `<div class="stat-value">${safeStatValue}</div>` : ''}
        ${safeCardLabel ? `<div class="stat-desc">${safeCardLabel}</div>` : ''}
      </div>` : ''}
    `;
  }

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700;800&display=swap" rel="stylesheet"/>
<script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"><\/script>
<style>${baseCss}</style>
</head>
<body>
<div class="scene">
  <div class="grid-bg"></div>
  <div class="deco-ring" style="width:700px;height:700px;transform:translate(-50%,-56%)"></div>
  <div class="deco-ring" style="width:500px;height:500px;transform:translate(-50%,-56%);border-color:${secondary}33"></div>
  ${bodyInner}
</div>
<script>
(function(){
  var tl = null;
  if (typeof gsap !== 'undefined') {
    tl = gsap.timeline({ paused: true });
    if (document.getElementById('badge')) {
      tl.fromTo('#badge', { opacity: 0.2, y: 20 }, { opacity: 1, y: 0, duration: 0.35, ease: 'power2.out' }, 0);
    }
    tl.fromTo('#hl',    { opacity: 0.2, y: 24 }, { opacity: 1, y: 0, duration: 0.4,  ease: 'power3.out' }, 0.08)
      .fromTo('#icon',  { opacity: 0.25, scale: 0.84 }, { opacity: 1, scale: 1, duration: 0.5, ease: 'back.out(1.4)' }, 0.16);
    if (document.getElementById('card')) {
      tl.fromTo('#card', { opacity: 0.2, y: 22 }, { opacity: 1, y: 0, duration: 0.4, ease: 'power2.out' }, 0.26);
    }
    tl.progress(1);
  }

  window.__onTick = function(localSec) {
    if (tl) tl.progress(Math.min(1, Math.max(0.05, localSec / 0.85)));
    if (typeof gsap !== 'undefined' && document.getElementById('icon')) {
      gsap.set('#icon', { y: Math.sin(localSec * 2.2) * 14 });
    }
    var meter = document.getElementById('meterFill');
    if (meter) {
      meter.style.width = Math.min(100, 18 + localSec * 28).toFixed(1) + '%';
    }
    document.querySelectorAll('.deco-ring').forEach(function(r, i) {
      var deg = (localSec * (i % 2 === 0 ? 18 : -14)) % 360;
      r.style.transform = 'translate(-50%, -56%) rotate(' + deg.toFixed(1) + 'deg)';
    });
  };
})();
<\/script>
</body>
</html>`;
}

// Keep alias export for backwards compatibility
export function createFallbackSceneHtml(segment, index, total, theme = {}, inlineIconSvg = '') {
  return renderTemplateSceneHtml({
    template: ['hero_stat', 'icon_focus', 'progress_card'][index % 3],
    badge: pickTopicTag(index, total),
    headline: segment.headline,
    statValue: segment.keyStat,
    cardLabel: segment.cardLabel,
    accent: segment.accentColor || theme.accent || '#E05A47',
    theme,
    inlineIconSvg,
    index,
    total
  });
}

export async function generateScenes({ topic, scriptData, timestampsData, llmSettings, skipLlm = false, theme = {} }) {
  await ensureDirs();
  const words    = timestampsData?.words || [];
  const duration = Number(timestampsData?.durationSec) || 0;
  const aligned  = alignSegmentsToWords(scriptData?.segments || [], words, duration);

  // Ask LLM ONLY for structured JSON metadata (never raw HTML/CSS)
  let llmPlan = null;
  let planSource = 'template';
  if (!skipLlm && aligned.length > 0) {
    try {
      llmPlan = await generateStructuredScenesPlan({
        topic: topic || scriptData?.title || 'معلومة علمية',
        segments: aligned,
        llmSettings,
        theme
      });
      planSource = 'llm-json';
    } catch (err) {
      planSource = `fallback (${err.message})`;
    }
  }

  const scenes = await Promise.all(aligned.map(async (seg, idx) => {
    const planItem = Array.isArray(llmPlan) && llmPlan[idx] ? llmPlan[idx] : {};
    const accent = /^#[0-9a-fA-F]{3,8}$/.test(planItem.accentColor || '')
      ? planItem.accentColor
      : (seg.accentColor || theme.accent || '#E05A47');

    const iconQuery = planItem.icon || seg.iconQuery || 'atom';
    const inlineIconSvg = await fetchInlineIconSvg(iconQuery, accent, 280);

    const badge     = sanitizePlainField(planItem.badge, 4, { arabicOnly: true, stripStepCounter: true }) || pickTopicTag(idx, aligned.length);
    const headline  = sanitizePlainField(planItem.headline, 6, { arabicOnly: true })  || seg.headline;
    const statValue = sanitizePlainField(planItem.statValue, 3, { arabicOnly: true }) || seg.keyStat;
    const cardLabel = sanitizePlainField(planItem.cardLabel, 5, { arabicOnly: true }) || seg.cardLabel || seg.headline;
    const template  = planItem.template || ['hero_stat', 'icon_focus', 'progress_card'][idx % 3];

    const html = renderTemplateSceneHtml({
      template,
      badge,
      headline,
      statValue,
      cardLabel,
      accent,
      theme,
      inlineIconSvg,
      index: idx,
      total: aligned.length
    });

    return {
      ...seg,
      headline,
      keyStat: statValue,
      cardLabel,
      accentColor: accent,
      iconQuery,
      template,
      badge,
      _icon: inlineIconSvg,
      source: planSource,
      html
    };
  }));

  // De-duplicate on-screen text: no same text twice in one scene or in consecutive scenes
  const norm = (t) => String(t || '').replace(/[\u064B-\u0652\u0640]/g, '').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const seen = new Set();
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const prev = i > 0 ? scenes[i - 1] : null;
    if (norm(sc.cardLabel) && (norm(sc.cardLabel) === norm(sc.headline) || (prev && norm(sc.cardLabel) === norm(prev.cardLabel)) || seen.has('c:' + norm(sc.cardLabel)))) {
      sc.cardLabel = '';
    }
    if (prev && norm(sc.headline) === norm(prev.headline)) {
      sc.headline = sanitizePlainField(sc.cardLabel, 6, { arabicOnly: true }) || sanitizePlainField(sc.narration, 4, { arabicOnly: true }) || sc.headline;
      if (norm(sc.cardLabel) === norm(sc.headline)) sc.cardLabel = '';
    }
    seen.add('c:' + norm(sc.cardLabel));
    sc.html = renderTemplateSceneHtml({
      template: sc.template,
      badge: sanitizePlainField(sc.badge || '', 4, { arabicOnly: true, stripStepCounter: true }) || pickTopicTag(i, scenes.length),
      headline: sc.headline,
      statValue: sc.keyStat,
      cardLabel: sc.cardLabel,
      accent: sc.accentColor,
      theme,
      inlineIconSvg: sc._icon || '',
      index: i,
      total: scenes.length
    });
    delete sc._icon;
  }

  const finalDuration = Math.max(duration, scenes.length ? scenes[scenes.length - 1].end : 0);
  const renderHtml = buildRenderHtml({ title: scriptData?.title || topic || 'Reel Studio', scenes, words, durationSec: finalDuration, theme });

  await fs.writeFile(path.join(OUTPUT_DIR, 'scenes.json'), JSON.stringify({ title: scriptData?.title || topic, durationSec: finalDuration, scenes }, null, 2), 'utf8');
  await fs.writeFile(path.join(OUTPUT_DIR, 'render.html'), renderHtml, 'utf8');

  return { durationSec: finalDuration, scenes, renderUrl: '/output/render.html' };
}

export function buildCaptionChunks(words) {
  if (!Array.isArray(words) || !words.length) return [];
  const chunks = []; let current = [], charCount = 0;
  for (const w of words) {
    const token = (w.word || w.rawWord || '').trim();
    if (!token) continue;
    const prev = current[current.length - 1];
    const gap  = prev ? w.start - prev.end : 0;
    if (current.length > 0 && (current.length >= 4 || charCount + token.length > 22 || gap > 0.35)) {
      chunks.push({ start: current[0].start, end: current[current.length - 1].end, words: current });
      current = []; charCount = 0;
    }
    current.push({ word: token, start: Number(w.start) || 0, end: Number(w.end) || 0 });
    charCount += token.length + 1;
  }
  if (current.length) chunks.push({ start: current[0].start, end: current[current.length - 1].end, words: current });
  for (let i = 0; i < chunks.length; i++) {
    const next = chunks[i + 1];
    chunks[i].displayEnd = next ? Math.min(next.start, chunks[i].end + 0.25) : chunks[i].end + 0.65;
  }
  return chunks;
}

export function buildRenderHtml({ title, scenes, words, durationSec, theme = {} }) {
  const chunks    = buildCaptionChunks(words);
  const accent    = theme.accent    || '#E05A47';
  const bg        = theme.bg        || '#0F172A';
  const surface   = theme.surface   || '#1E293B';
  const textColor = theme.text      || '#F1F5F9';

  const safePayload = Buffer.from(JSON.stringify({
    title: sanitizePlainField(title, 8) || 'Reel Studio',
    durationSec: durationSec || 10,
    scenes: (scenes || []).map(s => ({ id: s.id, headline: s.headline, start: s.start, end: s.end, accentColor: s.accentColor || accent, html: s.html })),
    chunks,
    accent
  }), 'utf8').toString('base64');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8"/>
<title>${escapeHtml(sanitizePlainField(title, 8) || 'Reel Studio')}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700;800&display=swap" rel="stylesheet"/>
<script src="https://cdn.jsdelivr.net/npm/gsap@3/dist/gsap.min.js"><\/script>
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1080px;height:1920px;overflow:hidden;background:${bg};font-family:'IBM Plex Sans Arabic',sans-serif;color:${textColor}}
#stage{position:relative;width:1080px;height:1920px;overflow:hidden;background:${bg}}
.scene-layer{position:absolute;inset:0;width:1080px;height:1920px;opacity:0;transform:scale(1.02);pointer-events:none;will-change:opacity,transform}
.scene-layer iframe{width:1080px;height:1920px;border:0;display:block;background:transparent}
.hud{position:absolute;top:48px;left:52px;right:52px;z-index:30;pointer-events:none;display:flex;flex-direction:column;gap:14px}
.prog-track{width:100%;height:7px;border-radius:999px;background:${surface}aa;overflow:hidden}
.prog-fill{width:0%;height:100%;border-radius:999px;background:linear-gradient(90deg,${accent},${theme.secondary || '#3B82F6'});box-shadow:0 0 14px ${accent}88}
.topic-pill{align-self:flex-start;padding:9px 22px;border-radius:999px;background:${surface}cc;border:1.5px solid ${accent}44;font-size:26px;font-weight:700;color:${textColor}}
.caps{position:absolute;left:52px;right:52px;bottom:140px;min-height:200px;z-index:40;display:flex;align-items:center;justify-content:center;pointer-events:none}
.cap-box{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:12px 16px;padding:22px 32px;border-radius:30px;background:${bg}ee;border:2px solid ${surface};box-shadow:0 20px 50px rgba(0,0,0,0.6);direction:rtl;text-align:center;max-width:980px}
.cap-box:empty{display:none}
.cw{display:inline-block;font-size:60px;font-weight:800;line-height:1.35;padding:4px 12px;border-radius:16px;color:${textColor}66}
.cw.spoken{color:${textColor}}
.cw.active{color:${bg};background:var(--cap-accent,${accent});transform:scale(1.12);border-radius:16px;box-shadow:0 0 28px var(--cap-accent,${accent})88}
</style>
</head>
<body>
<div id="stage">
  <div class="hud">
    <div class="prog-track"><div class="prog-fill" id="pf"></div></div>
    <div class="topic-pill" id="tp"></div>
  </div>
  <div id="sr"></div>
  <div class="caps"><div class="cap-box" id="cb"></div></div>
</div>
<script>
(function(){
const b64='${safePayload}';
const bin=atob(b64);
const bytes=new Uint8Array(bin.length);
for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
const D=JSON.parse(new TextDecoder().decode(bytes));
const sr=document.getElementById('sr');
const cb=document.getElementById('cb');
const pf=document.getElementById('pf');
const tp=document.getElementById('tp');
tp.textContent=D.title||'طب إزاي؟';

const layers=[];
const proms=D.scenes.map((sc,i)=>{
  const layer=document.createElement('div');
  layer.className='scene-layer';
  const ifr=document.createElement('iframe');
  ifr.setAttribute('sandbox','allow-scripts allow-same-origin');
  const loaded=new Promise(r=>{ ifr.addEventListener('load',r,{once:true}); setTimeout(r,2500); });
  ifr.srcdoc=sc.html;
  layer.appendChild(ifr);
  sr.appendChild(layer);
  layers.push({sc,layer,ifr,i});
  return loaded;
});

function seekFrame(doc,localSec){
  if(!doc)return;
  try{ const anims=doc.getAnimations?doc.getAnimations({subtree:true}):[];
    for(const a of anims){ if(a.playState!=='paused')a.pause(); a.currentTime=localSec*1000; }
  }catch(_){}
  try{ const svgs=doc.querySelectorAll('svg');
    for(const s of svgs){ if(typeof s.setCurrentTime==='function'){ s.pauseAnimations&&s.pauseAnimations(); s.setCurrentTime(Math.max(0,localSec)); } }
  }catch(_){}
}

window.__setVideoTime=function(t){
  const dur=Math.max(0.1,D.durationSec||1);
  t=Math.max(0,Math.min(dur,Number(t)||0));
  pf.style.width=((t/dur)*100).toFixed(2)+'%';
  const fw=0.28;
  for(const {sc,layer,ifr,i} of layers){
    const isLast=i===layers.length-1;
    const inRange=t>=sc.start-fw&&(isLast?true:t<=sc.end+fw);
    if(!inRange){layer.style.opacity='0';layer.style.transform='scale(1.02)';continue;}
    let op=1,sc2=1;
    if(i>0&&t<sc.start+fw){ const p=Math.max(0,Math.min(1,(t-(sc.start-fw))/(fw*2)));op=p;sc2=1.02-0.02*p; }
    else if(!isLast&&t>sc.end-fw){ const p=Math.max(0,Math.min(1,(t-(sc.end-fw))/(fw*2)));op=1-p;sc2=1-0.02*p; }
    layer.style.opacity=op.toFixed(3);
    layer.style.transform='scale('+sc2.toFixed(4)+')';
    const loc=Math.max(0,t-sc.start);
    seekFrame(ifr.contentDocument,loc);
    try{ ifr.contentWindow?.__onTick?.(loc,t); }catch(_){}
  }
  document.documentElement.style.setProperty('--cap-accent',D.accent||'${accent}');
  const cks=D.chunks||[];
  let ck=null;
  for(const c of cks){ if(t>=c.start-0.08&&t<=c.displayEnd){ck=c;break;} }
  if(!ck){cb.innerHTML='';return;}
  cb.innerHTML=ck.words.map(w=>{
    let cls='cw';
    if(t>=w.start-0.03&&t<=w.end+0.04)cls+=' active';
    else if(t>w.end+0.04)cls+=' spoken';
    return '<span class="'+cls+'">'+w.word.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')+'</span>';
  }).join('');
};

window.__ready=Promise.all(proms).then(async()=>{
  try{ await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,2000))]); }catch(_){}
  window.__setVideoTime(0);
  return true;
});

if(!location.search.includes('capture=1')){
  let st=null;
  function loop(ts){ if(!st)st=ts; const e=((ts-st)/1000)%(Math.max(1,D.durationSec||10)); window.__setVideoTime(e); requestAnimationFrame(loop); }
  window.__ready.then(()=>requestAnimationFrame(loop));
}
})();
</script>
</body>
</html>`;
}
