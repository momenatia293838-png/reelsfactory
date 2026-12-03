# Reel Studio (ريل ستوديو)

أداة تعمل محليا على جهازك لتوليد فيديوهات ريلز عمودية (1080×1920) باللهجة المصرية، تشرح مواضيع علمية بشكل بسيط: تكتب السكريبت، تسجل التعليق الصوتي، تضيف الترجمة المتزامنة، وتطلع فيديو جاهز للنشر.

## الأداة بتعمل إيه؟

1. تكتب موضوعا (مثال: "ليه بنسمع صدى الصوت؟").
2. نموذج ذكاء اصطناعي يكتب سكريبت قصيرا بالمصري العامي مع تقسيم المشاهد.
3. Gemini TTS يحول السكريبت إلى تعليق صوتي بصوت طبيعي.
4. Deepgram يستخرج توقيت كل كلمة عشان الترجمة تظهر متزامنة مع الصوت.
5. Playwright و FFmpeg يرسموا المشاهد ويجمعوا الفيديو النهائي.

كل حاجة بتشتغل من واجهة ويب محلية على المتصفح: `http://127.0.0.1:4301`

## المتطلبات

- Node.js نسخة 18 أو أحدث: https://nodejs.org
- FFmpeg (مع ffprobe) مضاف للـ PATH: https://ffmpeg.org/download.html
- خادم LLM محلي متوافق مع OpenAI API (مثلا LM Studio) لتوليد السكريبت. العنوان الافتراضي `http://127.0.0.1:31415/v1` وتقدر تغيره من الإعدادات. أي API متوافق مع OpenAI ينفع (حط baseUrl و apiKey و model في الإعدادات).
- مفتاح Google AI Studio (Gemini) للتعليق الصوتي.
- مفتاح Deepgram لتوقيتات الترجمة.

## التثبيت والتشغيل

1. نزل المشروع (Code ثم Download ZIP، أو `git clone`).
2. افتح الطرفية (Terminal) في فولدر المشروع ونفذ:
   ```
   npm run setup
   ```
   (ده بينزل الحزم ومتصفح Chromium الخاص بـ Playwright)
3. انسخ الملف `data/settings.example.json` إلى `data/settings.json` واملأ مفاتيحك فيه. أو شغل الأداة واملأ المفاتيح من صفحة الإعدادات في الواجهة.
4. شغل الأداة:
   - على ويندوز: دبل كليك على `Start-ReelStudio.bat`
   - أو من الطرفية: `npm start`
5. افتح المتصفح على `http://127.0.0.1:4301`

## منين تجيب المفاتيح؟

- Gemini (مجاني ضمن حدود الاستخدام): ادخل على https://aistudio.google.com وسجل بحساب جوجل، ثم Get API key.
- Deepgram (فيه رصيد مجاني عند التسجيل): ادخل على https://deepgram.com واعمل حساب، ثم من لوحة التحكم اعمل API Key.

## تنبيه مهم

ملف `data/settings.json` فيه مفاتيحك السرية. لا ترفعه على GitHub ولا تشاركه مع حد أبدا. المشروع مضبوط بحيث Git يتجاهله تلقائيا (موجود في .gitignore).

## الترخيص

MIT، شوف ملف LICENSE.

---

## English (short version)

Reel Studio is a local tool that generates vertical (1080x1920) Egyptian Arabic science explainer reels: an OpenAI-compatible LLM writes the script, Gemini TTS voices it, Deepgram aligns word-level subtitles, and Playwright + FFmpeg render the final MP3/MP4 through a local web UI at `http://127.0.0.1:4301`.

Requirements: Node.js 18+, FFmpeg (with ffprobe) on PATH, a local OpenAI-compatible LLM server (e.g. LM Studio), a Google AI Studio (Gemini) API key, and a Deepgram API key.

Setup:
1. Download or clone this repo.
2. Run `npm run setup`.
3. Copy `data/settings.example.json` to `data/settings.json` and fill in your keys (or use the settings page in the UI).
4. Run `Start-ReelStudio.bat` (Windows) or `npm start`, then open `http://127.0.0.1:4301`.

Never commit `data/settings.json`; it contains your secret API keys and is already listed in .gitignore.

License: MIT (see LICENSE).
