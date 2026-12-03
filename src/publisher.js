import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { OUTPUT_DIR, loadSettings, saveSettings } from './config.js';

const PORT = 4301;
const YOUTUBE_REDIRECT_URI = `http://127.0.0.1:${PORT}/oauth2callback/youtube`;
const TIKTOK_REDIRECT_URI  = `http://127.0.0.1:${PORT}/oauth2callback/tiktok`;

const pendingOAuthStates = new Map();

export function generatePublishMetadata({ script, topic } = {}) {
  const baseTitle = (script?.title || topic || 'معلومة علمية سريعة').trim();
  const shortTitle = baseTitle.length > 82 ? `${baseTitle.slice(0, 79)}...` : baseTitle;
  const title = shortTitle.includes('#Shorts') ? shortTitle : `${shortTitle} #Shorts`;

  const hook = (script?.hook || '').trim();
  const hashtags = '#Shorts #fyp #علوم #معلومات #طب_إزاي #مصر';
  const description = [
    hook || baseTitle,
    '',
    'شرح علمي سريع باللهجة المصرية — لو عجبتك المعلومة متنساش اللايك والمتابعة!',
    '',
    hashtags
  ].join('\n').trim();

  const tags = ['Shorts', 'fyp', 'علوم', 'معلومات عامة', 'طب إزاي', 'تبسيط العلوم', baseTitle.slice(0, 30)];

  return { title, description, hashtags, tags };
}

/* ══════════════════════════════════════════════════════════════
   YOUTUBE OAUTH2 & DATA API v3
   ══════════════════════════════════════════════════════════════ */

export function getYouTubeAuthUrl(settings) {
  const clientId = settings?.youtube?.clientId?.trim();
  if (!clientId) {
    throw new Error('يرجى إدخال YouTube Client ID وحفظ الإعدادات أولاً');
  }
  const state = randomBytes(16).toString('hex');
  pendingOAuthStates.set(state, { platform: 'youtube', createdAt: Date.now() });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: YOUTUBE_REDIRECT_URI,
    response_type: 'code',
    scope: [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly'
    ].join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state
  });

  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function handleYouTubeOAuthCallback({ code, state, error }) {
  if (error) throw new Error(`رفض يوتيوب التفويض: ${error}`);
  if (!code) throw new Error('رمز التفويض (code) مفقود من يوتيوب');
  if (state && pendingOAuthStates.has(state)) pendingOAuthStates.delete(state);

  const settings = await loadSettings();
  const { clientId, clientSecret } = settings.youtube || {};
  if (!clientId || !clientSecret) {
    throw new Error('YouTube Client ID أو Client Secret غير مضبوط في الإعدادات');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId.trim(),
      client_secret: clientSecret.trim(),
      redirect_uri: YOUTUBE_REDIRECT_URI,
      grant_type: 'authorization_code'
    })
  });

  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(`فشل استبدال توكن يوتيوب: ${tokenData.error_description || tokenData.error || tokenRes.status}`);
  }

  let channelTitle = settings.youtube?.channelTitle || 'قناة يوتيوب';
  let channelAvatar = settings.youtube?.channelAvatar || '';
  try {
    const chRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const chData = await chRes.json();
    const snippet = chData?.items?.[0]?.snippet;
    if (snippet) {
      channelTitle = snippet.title || channelTitle;
      channelAvatar = snippet.thumbnails?.default?.url || snippet.thumbnails?.medium?.url || '';
    }
  } catch {}

  const updated = await saveSettings({
    youtube: {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || settings.youtube?.refreshToken || '',
      tokenExpiry: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
      channelTitle,
      channelAvatar
    }
  });

  return updated.youtube;
}

export async function ensureYouTubeAccessToken(settings) {
  const yt = settings?.youtube || {};
  if (!yt.refreshToken && !yt.accessToken) {
    throw new Error('حساب يوتيوب غير مربوط — اربط القناة من الإعدادات أولاً');
  }
  if (yt.accessToken && yt.tokenExpiry && Date.now() < yt.tokenExpiry - 60_000) {
    return yt.accessToken;
  }
  if (!yt.refreshToken) {
    throw new Error('Refresh Token مفقود — أعد ربط قناة يوتيوب من الإعدادات');
  }
  if (!yt.clientId || !yt.clientSecret) {
    throw new Error('YouTube Client ID أو Client Secret مفقود');
  }

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: yt.clientId.trim(),
      client_secret: yt.clientSecret.trim(),
      refresh_token: yt.refreshToken,
      grant_type: 'refresh_token'
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`فشل تجديد توكن يوتيوب: ${data.error_description || data.error || res.status}`);
  }

  await saveSettings({
    youtube: {
      accessToken: data.access_token,
      tokenExpiry: Date.now() + (Number(data.expires_in) || 3600) * 1000
    }
  });
  return data.access_token;
}

export async function uploadToYouTube({ videoPath, title, description, tags = [], privacyStatus, settings }) {
  const targetVideo = videoPath || path.join(OUTPUT_DIR, 'final.mp4');
  if (!existsSync(targetVideo)) {
    throw new Error('ملف الفيديو final.mp4 غير موجود — قم بتصيير الفيديو أولاً');
  }

  const accessToken = await ensureYouTubeAccessToken(settings);
  const videoBuffer = await fs.readFile(targetVideo);
  const finalTitle = (title || 'فيديو علمي سريع #Shorts').slice(0, 100);
  const finalPrivacy = privacyStatus || settings?.youtube?.defaultPrivacy || 'private';

  // Step 1: Initiate resumable upload
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(videoBuffer.length),
        'X-Upload-Content-Type': 'video/mp4'
      },
      body: JSON.stringify({
        snippet: {
          title: finalTitle,
          description: description || `${finalTitle}\n#Shorts`,
          tags: Array.isArray(tags) ? tags.slice(0, 15) : ['Shorts', 'fyp'],
          categoryId: '27',
          defaultLanguage: 'ar',
          defaultAudioLanguage: 'ar'
        },
        status: {
          privacyStatus: finalPrivacy,
          selfDeclaredMadeForKids: false
        }
      })
    }
  );

  if (!initRes.ok) {
    const errText = await initRes.text();
    throw new Error(`فشل بدء رفع يوتيوب (${initRes.status}): ${errText.slice(0, 350)}`);
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('لم يُرجع يوتيوب رابط الرفع (Location header missing)');
  }

  // Step 2: Upload MP4 bytes
  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Length': String(videoBuffer.length),
      'Content-Type': 'video/mp4'
    },
    body: videoBuffer
  });

  const putText = await putRes.text();
  if (!putRes.ok) {
    throw new Error(`فشل رفع الفيديو إلى يوتيوب (${putRes.status}): ${putText.slice(0, 350)}`);
  }

  const uploaded = JSON.parse(putText);
  const videoId = uploaded.id;
  return {
    ok: true,
    platform: 'youtube',
    videoId,
    url: `https://youtube.com/shorts/${videoId}`,
    privacyStatus: finalPrivacy,
    message: `تم النشر على YouTube Shorts بنجاح (${finalPrivacy})`
  };
}

/* ══════════════════════════════════════════════════════════════
   TIKTOK LOGIN KIT & CONTENT POSTING API v2
   ══════════════════════════════════════════════════════════════ */

export function getTikTokAuthUrl(settings) {
  const clientKey = settings?.tiktok?.clientKey?.trim();
  if (!clientKey) {
    throw new Error('يرجى إدخال TikTok Client Key وحفظ الإعدادات أولاً');
  }
  const state = randomBytes(16).toString('hex');
  pendingOAuthStates.set(state, { platform: 'tiktok', createdAt: Date.now() });

  const params = new URLSearchParams({
    client_key: clientKey,
    scope: 'user.info.basic,video.upload,video.publish',
    response_type: 'code',
    redirect_uri: TIKTOK_REDIRECT_URI,
    state
  });

  return `https://www.tiktok.com/v2/auth/authorize/?${params.toString()}`;
}

export async function handleTikTokOAuthCallback({ code, state, error, error_description }) {
  if (error) throw new Error(`رفض تيك توك التفويض: ${error_description || error}`);
  if (!code) throw new Error('رمز التفويض (code) مفقود من تيك توك');
  if (state && pendingOAuthStates.has(state)) pendingOAuthStates.delete(state);

  const settings = await loadSettings();
  const { clientKey, clientSecret } = settings.tiktok || {};
  if (!clientKey || !clientSecret) {
    throw new Error('TikTok Client Key أو Client Secret غير مضبوط في الإعدادات');
  }

  const tokenRes = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: clientKey.trim(),
      client_secret: clientSecret.trim(),
      code,
      grant_type: 'authorization_code',
      redirect_uri: TIKTOK_REDIRECT_URI
    })
  });

  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.access_token) {
    throw new Error(`فشل استبدال توكن تيك توك: ${tokenData.error_description || tokenData.message || tokenRes.status}`);
  }

  let displayName = 'حساب تيك توك';
  let username = '';
  let avatarUrl = '';
  try {
    const uRes = await fetch('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,username', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const uJson = await uRes.json();
    const u = uJson?.data?.user;
    if (u) {
      displayName = u.display_name || displayName;
      username = u.username || '';
      avatarUrl = u.avatar_url || '';
    }
  } catch {}

  const updated = await saveSettings({
    tiktok: {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || settings.tiktok?.refreshToken || '',
      tokenExpiry: Date.now() + (Number(tokenData.expires_in) || 86400) * 1000,
      openId: tokenData.open_id || '',
      displayName,
      username,
      avatarUrl
    }
  });

  return updated.tiktok;
}

export async function ensureTikTokAccessToken(settings) {
  const tt = settings?.tiktok || {};
  if (!tt.accessToken && !tt.refreshToken) {
    throw new Error('حساب تيك توك غير مربوط — اربط الحساب من الإعدادات أولاً');
  }
  if (tt.accessToken && tt.tokenExpiry && Date.now() < tt.tokenExpiry - 60_000) {
    return tt.accessToken;
  }
  if (!tt.refreshToken) {
    throw new Error('Refresh Token مفقود — أعد ربط حساب تيك توك من الإعدادات');
  }
  if (!tt.clientKey || !tt.clientSecret) {
    throw new Error('TikTok Client Key أو Client Secret مفقود');
  }

  const res = await fetch('https://open.tiktokapis.com/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_key: tt.clientKey.trim(),
      client_secret: tt.clientSecret.trim(),
      grant_type: 'refresh_token',
      refresh_token: tt.refreshToken
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`فشل تجديد توكن تيك توك: ${data.error_description || data.message || res.status}`);
  }

  await saveSettings({
    tiktok: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || tt.refreshToken,
      tokenExpiry: Date.now() + (Number(data.expires_in) || 86400) * 1000
    }
  });
  return data.access_token;
}

export async function uploadToTikTok({ videoPath, title, privacyLevel, settings }) {
  const targetVideo = videoPath || path.join(OUTPUT_DIR, 'final.mp4');
  if (!existsSync(targetVideo)) {
    throw new Error('ملف الفيديو final.mp4 غير موجود — قم بتصيير الفيديو أولاً');
  }

  const accessToken = await ensureTikTokAccessToken(settings);
  const videoBuffer = await fs.readFile(targetVideo);
  const videoSize = videoBuffer.length;
  const maxSingleChunk = 64 * 1024 * 1024;
  const chunkSize = videoSize <= maxSingleChunk ? videoSize : 10 * 1024 * 1024;
  const totalChunkCount = Math.max(1, Math.ceil(videoSize / chunkSize));
  const finalPrivacy = privacyLevel || settings?.tiktok?.defaultPrivacy || 'SELF_ONLY';

  // Step 1: Initialize FILE_UPLOAD post
  const initRes = await fetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8'
    },
    body: JSON.stringify({
      post_info: {
        title: (title || 'معلومة علمية سريعة #fyp').slice(0, 2200),
        privacy_level: finalPrivacy,
        disable_duet: false,
        disable_comment: false,
        disable_stitch: false
      },
      source_info: {
        source: 'FILE_UPLOAD',
        video_size: videoSize,
        chunk_size: chunkSize,
        total_chunk_count: totalChunkCount
      }
    })
  });

  const initJson = await initRes.json();
  if (!initRes.ok || (initJson?.error?.code && initJson.error.code !== 'ok')) {
    throw new Error(`فشل تهيئة رفع تيك توك: ${initJson?.error?.message || initRes.status}`);
  }

  const publishId = initJson?.data?.publish_id;
  const uploadUrl = initJson?.data?.upload_url;
  if (!uploadUrl) {
    throw new Error('لم يُرجع تيك توك رابط الرفع (upload_url)');
  }

  // Step 2: Upload chunks
  for (let idx = 0; idx < totalChunkCount; idx++) {
    const start = idx * chunkSize;
    const end = Math.min(videoSize, start + chunkSize) - 1;
    const slice = videoBuffer.subarray(start, end + 1);

    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(slice.length),
        'Content-Range': `bytes ${start}-${end}/${videoSize}`
      },
      body: slice
    });
    if (!putRes.ok) {
      const errTxt = await putRes.text();
      throw new Error(`فشل رفع الجزء ${idx + 1} إلى تيك توك (${putRes.status}): ${errTxt.slice(0, 250)}`);
    }
  }

  // Step 3: Fetch publish status
  let status = 'PROCESSING_UPLOAD';
  try {
    const stRes = await fetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8'
      },
      body: JSON.stringify({ publish_id: publishId })
    });
    const stJson = await stRes.json();
    if (stJson?.data?.status) status = stJson.data.status;
  } catch {}

  return {
    ok: true,
    platform: 'tiktok',
    publishId,
    status,
    privacyLevel: finalPrivacy,
    message: `تم إرسال الفيديو إلى تيك توك بنجاح (${status})`
  };
}
