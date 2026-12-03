import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR   = path.resolve(__dirname, '..');
export const DATA_DIR   = path.join(ROOT_DIR, 'data');
export const OUTPUT_DIR = path.join(ROOT_DIR, 'output');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const REFERENCES_DIR = path.join(ROOT_DIR, 'references');
export const SETTINGS_PATH  = path.join(DATA_DIR, 'settings.json');
export const STYLE_GUIDE_PATH = path.join(REFERENCES_DIR, 'script-style.md');

export const DEFAULT_SETTINGS = {
  llm: {
    baseUrl: 'http://127.0.0.1:31415/v1',
    apiKey:  '',
    model:   'auto'
  },
  elevenlabs: {
    apiKey:    '',
    voiceId:   '',
    voiceName: '',
    modelId:   'eleven_multilingual_v2',
    speed:     1.05,
    stability: 0.45
  },
  deepgram: {
    apiKey:   '',
    model:    'nova-3',
    language: 'ar'
  },
  render: {
    fps:    30,
    width:  1080,
    height: 1920
  },
  theme: {
    mode:        'dark',               // 'dark' | 'light'
    bg:          '#0F172A',
    accent:      '#E05A47',
    secondary:   '#3B82F6',
    surface:     '#1E293B',
    text:        '#F1F5F9'
  },
  pipeline: {
    mode: 'approve'   // 'auto' | 'approve'
  },
  youtube: {
    clientId: '',
    clientSecret: '',
    refreshToken: '',
    accessToken: '',
    tokenExpiry: 0,
    channelTitle: '',
    channelAvatar: '',
    defaultPrivacy: 'private'
  },
  tiktok: {
    clientKey: '',
    clientSecret: '',
    accessToken: '',
    refreshToken: '',
    tokenExpiry: 0,
    openId: '',
    displayName: '',
    username: '',
    avatarUrl: '',
    defaultPrivacy: 'SELF_ONLY'
  }
};

export const LIGHT_THEME_DEFAULTS = {
  bg:        '#F5F0E6',
  accent:    '#E05A47',
  secondary: '#3B82F6',
  surface:   '#FFFDF8',
  text:      '#1E293B'
};

export async function ensureDirs() {
  await fs.mkdir(DATA_DIR,     { recursive: true });
  await fs.mkdir(OUTPUT_DIR,   { recursive: true });
  await fs.mkdir(PROJECTS_DIR, { recursive: true });
}

function mergeDeep(target, source) {
  const out = { ...target };
  if (!source || typeof source !== 'object') return out;
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof out[key] === 'object') {
      out[key] = mergeDeep(out[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export async function loadSettings() {
  await ensureDirs();
  try {
    const raw  = await fs.readFile(SETTINGS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return mergeDeep(DEFAULT_SETTINGS, parsed);
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export async function saveSettings(newSettings) {
  await ensureDirs();
  const current = await loadSettings();
  const merged  = mergeDeep(current, newSettings);
  merged.elevenlabs.speed     = Math.min(1.2, Math.max(0.7, Number(merged.elevenlabs.speed)     || 1.0));
  merged.elevenlabs.stability = Math.min(1,   Math.max(0,   Number(merged.elevenlabs.stability) || 0.5));
  merged.render.fps    = Math.min(60, Math.max(15, Number(merged.render.fps) || 30));
  merged.render.width  = 1080;
  merged.render.height = 1920;
  await fs.writeFile(SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

export async function loadStyleGuide() {
  try { return await fs.readFile(STYLE_GUIDE_PATH, 'utf8'); }
  catch { return ''; }
}

/* ── Projects ─────────────────────────────────────────────────── */

export async function listProjects() {
  await ensureDirs();
  let entries = [];
  try { entries = await fs.readdir(PROJECTS_DIR); } catch { return []; }
  const projects = [];
  for (const name of entries) {
    const metaPath = path.join(PROJECTS_DIR, name, 'meta.json');
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
      projects.push(meta);
    } catch { /* skip corrupt */ }
  }
  return projects.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function saveProject({ id, topic, script, thumbnailPath }) {
  await ensureDirs();
  const projectDir = path.join(PROJECTS_DIR, id);
  await fs.mkdir(projectDir, { recursive: true });

  const hasVideo  = await fs.access(path.join(OUTPUT_DIR, 'final.mp4')).then(() => true).catch(() => false);
  const hasAudio  = await fs.access(path.join(OUTPUT_DIR, 'audio.mp3')).then(() => true).catch(() => false);
  const hasRender = await fs.access(path.join(OUTPUT_DIR, 'render.html')).then(() => true).catch(() => false);

  // Copy outputs into project folder
  const copies = [
    hasVideo  && fs.copyFile(path.join(OUTPUT_DIR, 'final.mp4'),   path.join(projectDir, 'final.mp4')),
    hasAudio  && fs.copyFile(path.join(OUTPUT_DIR, 'audio.mp3'),   path.join(projectDir, 'audio.mp3')),
    hasRender && fs.copyFile(path.join(OUTPUT_DIR, 'render.html'), path.join(projectDir, 'render.html')),
    script    && fs.writeFile(path.join(projectDir, 'script.json'), JSON.stringify(script, null, 2), 'utf8')
  ].filter(Boolean);
  await Promise.all(copies);

  const meta = {
    id,
    topic:     topic || (script?.title) || 'بدون عنوان',
    title:     script?.title || topic || 'بدون عنوان',
    createdAt: new Date().toISOString(),
    hasVideo,
    hasAudio,
    hasRender
  };
  await fs.writeFile(path.join(projectDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

export async function loadProject(id) {
  const projectDir = path.join(PROJECTS_DIR, id);
  const meta   = JSON.parse(await fs.readFile(path.join(projectDir, 'meta.json'), 'utf8'));
  let script = null;
  try { script = JSON.parse(await fs.readFile(path.join(projectDir, 'script.json'), 'utf8')); } catch {}

  // Restore outputs to working output dir
  const restores = [
    meta.hasVideo  && fs.copyFile(path.join(projectDir, 'final.mp4'),   path.join(OUTPUT_DIR, 'final.mp4')),
    meta.hasAudio  && fs.copyFile(path.join(projectDir, 'audio.mp3'),   path.join(OUTPUT_DIR, 'audio.mp3')),
    meta.hasRender && fs.copyFile(path.join(projectDir, 'render.html'), path.join(OUTPUT_DIR, 'render.html'))
  ].filter(Boolean);
  await Promise.all(restores);

  if (script) {
    await fs.writeFile(path.join(OUTPUT_DIR, 'script.json'), JSON.stringify(script, null, 2), 'utf8');
  }

  return { meta, script };
}

export async function deleteProject(id) {
  const projectDir = path.join(PROJECTS_DIR, id);
  await fs.rm(projectDir, { recursive: true, force: true });
}
