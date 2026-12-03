import { loadStyleGuide } from './config.js';

function buildChatCompletionsUrl(baseUrl) {
  let clean = (baseUrl || 'http://127.0.0.1:31415/v1').trim().replace(/\/+$/, '');
  // Avoid Windows IPv4/IPv6 ::1 vs 127.0.0.1 mismatch in Node fetch
  clean = clean.replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/(v\d+|v\d+beta|openai)$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export function extractJsonFromText(text) {
  if (!text || typeof text !== 'string') throw new Error('Empty response from LLM');
  const trimmed = text.trim();
  try { return JSON.parse(trimmed); } catch {}
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) { try { return JSON.parse(fenced[1].trim()); } catch {} }
  const fb = trimmed.indexOf('{'), lb = trimmed.lastIndexOf('}');
  const fa = trimmed.indexOf('['), la = trimmed.lastIndexOf(']');
  if (fa !== -1 && la > fa && (fb === -1 || fa < fb)) {
    try { return JSON.parse(trimmed.slice(fa, la + 1)); } catch {}
  }
  if (fb !== -1 && lb > fb) { try { return JSON.parse(trimmed.slice(fb, lb + 1)); } catch {} }
  throw new Error('Failed to parse JSON from LLM response');
}

export async function callChatCompletion({ messages, llmSettings, temperature = 0.7, maxTokens = 3000 }) {
  const endpointUrl = buildChatCompletionsUrl(llmSettings?.baseUrl);
  const headers = { 'Content-Type': 'application/json' };
  if (llmSettings?.apiKey?.trim()) headers.Authorization = `Bearer ${llmSettings.apiKey.trim()}`;
  const controller = new AbortController();
  const timeout    = setTimeout(() => controller.abort(), 90_000);
  try {
    const res = await fetch(endpointUrl, {
      method: 'POST', headers, signal: controller.signal,
      body: JSON.stringify({ model: llmSettings?.model || 'auto', messages, temperature, max_tokens: maxTokens })
    });
    const rawText = await res.text();
    if (!res.ok) throw new Error(`LLM API error (${res.status}): ${rawText.slice(0, 400)}`);
    const data = JSON.parse(rawText);
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new Error('LLM returned no message content');
    return content;
  } finally { clearTimeout(timeout); }
}

const DURATION_PRESETS = {
  10: { words: '25 إلى 30 كلمة', scenes: '2 إلى 3 مشاهد سريعة جداً', sceneCount: 3 },
  20: { words: '50 إلى 55 كلمة', scenes: '3 إلى 4 مشاهد', sceneCount: 4 },
  30: { words: '75 إلى 85 كلمة', scenes: '5 مشاهد', sceneCount: 5 },
  60: { words: '150 إلى 165 كلمة', scenes: '6 إلى 7 مشاهد مفصلة', sceneCount: 7 }
};

export function stripMetadataFromNarration(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\b(?:Visual\s*concept|Icon\s*query|Key\s*stat|Keystat|Accent\s*color|Headline|Card\s*label|Narration|Role|ID|Title|Hook)\s*:\s*/gi, ' ')
    .replace(/#\S+/g, ' ')
    .replace(/[*_`~{}\[\]"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeTtsText(input) {
  if (!input) return '';
  const raw = String(input).trim();
  const looksLikeJsonOrMeta = /\{|"scenes"|"segments"|"narration"|Visual\s*concept\s*:|Icon\s*query\s*:|Keystat\s*:/i.test(raw);

  if (looksLikeJsonOrMeta) {
    // 1. Try parsing JSON and extracting only narration fields
    try {
      const parsed = extractJsonFromText(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed?.segments || parsed?.scenes);
      if (Array.isArray(list) && list.length) {
        const joined = list.map(s => stripMetadataFromNarration(s?.narration || '')).filter(Boolean).join(' ');
        if (joined) return joined;
      }
      if (typeof parsed?.cleanNarrationText === 'string' && parsed.cleanNarrationText.trim()) {
        return stripMetadataFromNarration(parsed.cleanNarrationText);
      }
    } catch {}

    // 2. Regex extract all "narration": "..." values if JSON was truncated
    const matches = [...raw.matchAll(/"narration"\s*:\s*"((?:[^"\\]|\\.)*)"/gi)];
    if (matches.length) {
      const extracted = matches
        .map(m => stripMetadataFromNarration(m[1].replace(/\\n/g, ' ').replace(/\\"/g, '"')))
        .filter(Boolean)
        .join(' ');
      if (extracted) return extracted;
    }

    // 3. Line-by-line filter removing metadata lines
    const cleanLines = raw
      .split(/\r?\n/)
      .filter(line => !/^\s*(?:Visual\s*concept|Icon\s*query|Key\s*stat|Keystat|Accent\s*color|Headline|Card\s*label|Role|ID)\s*:/i.test(line))
      .map(line => line.replace(/^\s*Narration\s*:\s*/i, ''))
      .map(stripMetadataFromNarration)
      .filter(Boolean);
    return cleanLines.join(' ').trim();
  }

  return stripMetadataFromNarration(raw);
}

export async function generateEgyptianScript({ topic, extraNotes = '', durationSeconds = 30, llmSettings }) {
  if (!topic?.trim()) throw new Error('Topic is required');
  const styleGuide = await loadStyleGuide();
  const dur = [10, 20, 30, 60].includes(Number(durationSeconds)) ? Number(durationSeconds) : 30;
  const preset = DURATION_PRESETS[dur];

  const systemPrompt = `أنت كاتب سكريبتات فيديوهات علمية سريعة (Reels / Shorts) باللهجة المصرية العامية.
يجب أن تلتزم التزاماً تاماً بالمرجع التالي لأسلوب الكتابة:

${styleGuide}

قواعد إضافية مهمة:
1. اكتب السكريبت كله باللهجة المصرية العامية الطبيعية المنطوقة (بدون فصحى جامدة، وبدون إيموجي أو هاشتاجات في النص المنطوق).
2. المدة المطلوبة للفيديو: ${dur} ثانية — التزم بدقة بعدد كلمات بين ${preset.words} وعدد مشاهد ${preset.scenes}.
3. حقول headline و cardLabel بتظهر على الشاشة، فاكتبها بالعامية المصرية (مش فصحى)، وكل مشهد له headline و cardLabel مختلفين عن باقي المشاهد، وcardLabel ما يكررش الـ headline.
3. قسّم السكريبت إلى ${preset.scenes} متتابعة، كل مشهد يغطي جملة أو جملتين متكاملتين.
4. أخرج النتيجة بصيغة JSON فقط بدون أي نص خارج الـ JSON، بالهيكل التالي:
{
  "title": "عنوان جذاب مختصر بالعربي",
  "hook": "جملة الافتتاحية الصادمة + طب إزاي؟",
  "fullScript": "السكريبت الكامل متصل وجاهز للقراءة الصوتية بنفس الترتيب",
  "segments": [
    {
      "id": 1,
      "role": "hook",
      "headline": "عنوان قصير بالعربية فقط (2-4 كلمات، ممنوع أي كلمات إنجليزية أو فرانكو)",
      "cardLabel": "عبارة بصرية مختصرة بالعربية فقط (2-5 كلمات جذابة، وليست وصفاً إخراجياً)",
      "narration": "النص المنطوق لهذا المشهد بالضبط كما ورد في fullScript",
      "visualConcept": "وصف بصري إخراجي داخلي فقط لا يظهر للمشاهد",
      "iconQuery": "single english keyword for Iconify icon, e.g. 'x-ray' or 'atom' or 'brain'",
      "keyStat": "رقم أو مصطلح علمي بالعربية (مثل 100 هرتز أو 50% — ممنوع الإنجليزية)",
      "accentColor": "#E05A47"
    }
  ]
}`;

  const userPrompt = `الموضوع: ${topic.trim()}
المدة المطلوبة: ${dur} ثانية (${preset.words}، مقسمة إلى ${preset.scenes})${extraNotes ? `\nملاحظات إضافية: ${extraNotes.trim()}` : ''}

تأكد أن المشهد الأول يبدأ فوراً بهوك صادم ثم "طب إزاي؟" (أو "تعالى أقولك إزاي")، وأن باقي المشاهد تشرح الفكرة علمياً بأسلوب سؤال وجواب سريع وأرقام واضحة، والمشهد الأخير يختم بجملة قوية سريعة.`;

  const content = await callChatCompletion({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: userPrompt }
    ],
    llmSettings, temperature: 0.75, maxTokens: dur >= 60 ? 3500 : 2500
  });

  let parsed;
  try {
    parsed = extractJsonFromText(content);
  } catch {
    const cleanedPlain = sanitizeTtsText(content);
    const lines = cleanedPlain.split(/(?<=[.!؟\n])\s+/).filter(Boolean);
    const segments = lines.slice(0, preset.sceneCount).map((line, idx) => ({
      id: idx + 1, role: idx === 0 ? 'hook' : 'body',
      headline: topic.trim().slice(0, 28), narration: stripMetadataFromNarration(line),
      visualConcept: `رسم علمي توضيحي للمشهد ${idx + 1}`, iconQuery: 'atom',
      keyStat: '', accentColor: ['#E05A47','#3B82F6','#10B981','#F59E0B','#8B5CF6'][idx % 5]
    }));
    parsed = { title: topic.trim(), hook: lines[0] || '', segments };
  }

  if (!Array.isArray(parsed.segments) || !parsed.segments.length) {
    const fallbackText = sanitizeTtsText(parsed.fullScript || content);
    parsed.segments = fallbackText.split(/(?<=[.!؟])\s+/).filter(Boolean).map((s, idx) => ({
      id: idx + 1, role: idx === 0 ? 'hook' : 'body', headline: parsed.title || topic,
      narration: stripMetadataFromNarration(s), visualConcept: `توضيح بصري: ${s}`, iconQuery: 'atom',
      keyStat: '', accentColor: ['#E05A47','#3B82F6','#10B981','#F59E0B','#8B5CF6'][idx % 5]
    }));
  }

  // Strictly sanitize each narration and build cleanNarrationText from segments ONLY
  parsed.segments = parsed.segments.map(seg => ({
    ...seg,
    narration: stripMetadataFromNarration(seg.narration || '')
  }));
  const cleanNarrationText = parsed.segments
    .map(s => s.narration.trim())
    .filter(Boolean)
    .join(' ');

  parsed.cleanNarrationText = cleanNarrationText;
  parsed.fullScript = cleanNarrationText;
  parsed.durationSeconds = dur;
  return parsed;
}

export async function generateStructuredScenesPlan({ topic, segments, llmSettings, theme }) {
  const count = Math.max(1, (segments || []).length);
  const accentDefault = theme?.accent || '#E05A47';

  const systemPrompt = `You are a science reel art director. Output ONLY a strict JSON array of ${count} scene objects (no markdown, no explanation, no HTML, no CSS).
Each object MUST have ONLY these exact keys:
{
  "badge": "2-3 meaningful Arabic topic words ONLY (e.g. حقيقة صادمة, السر العلمي, السبب الحقيقي, الخلاصة) — NEVER write الخطوة X من Y or Step X of Y",
  "headline": "3-5 Arabic words max (100% Arabic script, NO Latin/English or Franco-Arabic like Madar Kohri)",
  "icon": "mdi:icon-name (valid Iconify icon like mdi:thermometer, mdi:atom, mdi:coffee, mdi:brain, mdi:lightning-bolt, mdi:weather-sunset)",
  "statValue": "optional short Arabic/numeric stat like 100 هرتز or 50% or 0.5 تسلا (NO English words)",
  "cardLabel": "2-4 Arabic words max (100% Arabic script, NO English or Franco-Arabic)",
  "accentColor": "#hex color like ${accentDefault} or #3B82F6 or #10B981",
  "template": "hero_stat or icon_focus or progress_card"
}
Rules:
- NEVER write HTML, CSS, or English/Franco-Arabic words in badge, headline, statValue, or cardLabel.
- NEVER use step counters like "الخطوة 2 من 4" or "Step 2 of 4" in badge.
- Write all units in Arabic (e.g. "100 هرتز", "0.5 تسلا", "5 ساعات").
- اللهجة: كل النصوص العربية اللي بتظهر على الشاشة (badge, headline, statValue, cardLabel) لازم تكون بالعامية المصرية البسيطة زي كلام الراوي، مش فصحى. مثال: بدل "لماذا تكرهون تسجيلاتنا" اكتب "ليه بتكره صوتك؟"، وبدل "اهتزاز عظم الجمجمة" اكتب "الصوت بيهز عضم راسك". استخدم كلمات زي: ليه، إزاي، دي، ده، بيحصل، عشان، كده.
- التنوع: كل مشهد لازم يكون له headline و cardLabel مختلفين تماماً عن باقي المشاهد. ممنوع تكرار نفس العبارة أو نفس المعنى في مشهدين، وممنوع يكون cardLabel نفس headline في نفس المشهد. cardLabel يضيف معلومة جديدة من الـ narration، مش يعيد العنوان.`;

  const segmentsSummary = (segments || []).map((s, i) => ({
    index: i + 1,
    role: s.role || 'body',
    headline: s.headline || '',
    narration: s.narration || '',
    keyStat: s.keyStat || ''
  }));

  const userPrompt = `Topic: ${topic}\nSegments:\n${JSON.stringify(segmentsSummary, null, 2)}\n\nReturn ONLY the JSON array of ${count} objects.`;

  const content = await callChatCompletion({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: userPrompt }
    ],
    llmSettings,
    temperature: 0.45,
    maxTokens: 1600
  });

  const parsed = extractJsonFromText(content);
  const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.scenes) ? parsed.scenes : null);
  if (!arr || !arr.length) {
    throw new Error('LLM did not return a valid scenes JSON array');
  }
  return arr;
}
