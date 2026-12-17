// On-device translation through Chrome's built-in Translator and Language Detector APIs
// (Chrome 138+ on desktop). No server, key or network request is added by this extension:
// Chrome downloads its language pack once and does the translation locally.
//
// This file is loaded by the service worker (importScripts), the popup and the viewer.
// It only exposes small helpers around the browser APIs; the translation queue lives in
// background.js, so the language packs are warmed up in the page where the user clicked.

const MT_TX = (() => {
  // Languages supported by Chrome's Translator API. `native` is used in the UI and in exports;
  // `name` (English) makes the list easy to search in code and for language names in old files.
  const LANGUAGES = [
    { code: "en", name: "English", native: "English" },
    { code: "th", name: "Thai", native: "ไทย" },
    { code: "ar", name: "Arabic", native: "العربية" },
    { code: "bg", name: "Bulgarian", native: "Български" },
    { code: "bn", name: "Bengali", native: "বাংলা" },
    { code: "cs", name: "Czech", native: "Čeština" },
    { code: "da", name: "Danish", native: "Dansk" },
    { code: "de", name: "German", native: "Deutsch" },
    { code: "el", name: "Greek", native: "Ελληνικά" },
    { code: "es", name: "Spanish", native: "Español" },
    { code: "fi", name: "Finnish", native: "Suomi" },
    { code: "fr", name: "French", native: "Français" },
    { code: "he", name: "Hebrew", native: "עברית" },
    { code: "hi", name: "Hindi", native: "हिन्दी" },
    { code: "hr", name: "Croatian", native: "Hrvatski" },
    { code: "hu", name: "Hungarian", native: "Magyar" },
    { code: "id", name: "Indonesian", native: "Bahasa Indonesia" },
    { code: "it", name: "Italian", native: "Italiano" },
    { code: "ja", name: "Japanese", native: "日本語" },
    { code: "kn", name: "Kannada", native: "ಕನ್ನಡ" },
    { code: "ko", name: "Korean", native: "한국어" },
    { code: "lt", name: "Lithuanian", native: "Lietuvių" },
    { code: "mr", name: "Marathi", native: "मराठी" },
    { code: "nl", name: "Dutch", native: "Nederlands" },
    { code: "no", name: "Norwegian", native: "Norsk" },
    { code: "pl", name: "Polish", native: "Polski" },
    { code: "pt", name: "Portuguese", native: "Português" },
    { code: "ro", name: "Romanian", native: "Română" },
    { code: "ru", name: "Russian", native: "Русский" },
    { code: "sk", name: "Slovak", native: "Slovenčina" },
    { code: "sl", name: "Slovenian", native: "Slovenščina" },
    { code: "sv", name: "Swedish", native: "Svenska" },
    { code: "ta", name: "Tamil", native: "தமிழ்" },
    { code: "te", name: "Telugu", native: "తెలుగు" },
    { code: "tr", name: "Turkish", native: "Türkçe" },
    { code: "uk", name: "Ukrainian", native: "Українська" },
    { code: "vi", name: "Vietnamese", native: "Tiếng Việt" },
    { code: "zh", name: "Chinese (Simplified)", native: "简体中文" },
    { code: "zh-Hant", name: "Chinese (Traditional)", native: "繁體中文" },
  ];
  const languageOf = (code) => LANGUAGES.find((l) => l.code.toLowerCase() === String(code || "").toLowerCase()) || null;
  const languageName = (code) => { const l = languageOf(code); return l ? l.native : String(code || ""); };
  const isLanguage = (code) => !!languageOf(code);

  function normalizedLanguage(code) {
    const raw = String(code || "").toLowerCase();
    const exact = LANGUAGES.find((l) => l.code.toLowerCase() === raw);
    if (exact) return exact.code;
    if (raw.startsWith("zh")) return /hant|tw|hk|mo/.test(raw) ? "zh-Hant" : "zh";
    const base = raw.split("-")[0];
    return (LANGUAGES.find((l) => l.code.toLowerCase() === base) || {}).code || null;
  }

  const hasTranslator = () => typeof self !== "undefined" && !!self.Translator && typeof self.Translator.create === "function";
  const hasDetector = () => typeof self !== "undefined" && !!self.LanguageDetector && typeof self.LanguageDetector.create === "function";

  // "available", "downloadable" or "unavailable" (or "no-api" on a browser older than Chrome 138).
  async function availability(sourceLanguage, targetLanguage) {
    if (!hasTranslator()) return "no-api";
    try {
      return await self.Translator.availability({ sourceLanguage, targetLanguage });
    } catch {
      return "unavailable";
    }
  }

  // One translator per language pair per context. A rejected creation is removed so a later
  // click (with user activation) can try again. `onProgress` receives 0..1 download progress.
  const translators = new Map();
  function getTranslator(sourceLanguage, targetLanguage, onProgress) {
    const key = sourceLanguage + ">" + targetLanguage;
    let pending = translators.get(key);
    if (!pending) {
      pending = self.Translator.create({
        sourceLanguage, targetLanguage,
        monitor(m) {
          if (typeof onProgress === "function") m.addEventListener("downloadprogress", (e) => onProgress(e.loaded || 0));
        },
      });
      translators.set(key, pending);
      pending.catch(() => translators.delete(key));
    }
    return pending;
  }

  let detectorPromise = null;
  function getDetector() {
    if (!hasDetector()) return Promise.reject(new Error("Language Detector is not available"));
    if (!detectorPromise) {
      detectorPromise = self.LanguageDetector.create();
      detectorPromise.catch(() => { detectorPromise = null; });
    }
    return detectorPromise;
  }

  // A small, dependency-free guess used only when the on-device detector can't be created.
  // It tells the main scripts apart; for Latin-script languages it assumes English.
  function guessLanguage(text) {
    const s = String(text || "");
    if (/[\u0E00-\u0E7F]/.test(s)) return "th";
    if (/[\u3040-\u30FF]/.test(s)) return "ja";
    if (/[\uAC00-\uD7AF]/.test(s)) return "ko";
    if (/[\u4E00-\u9FFF]/.test(s)) return "zh";
    if (/[\u0600-\u06FF]/.test(s)) return "ar";
    if (/[\u0590-\u05FF]/.test(s)) return "he";
    if (/[\u0900-\u097F]/.test(s)) return "hi";
    if (/[\u0400-\u04FF]/.test(s)) return "ru";
    if (/[\u0370-\u03FF]/.test(s)) return "el";
    return "en";
  }

  // Detect the language of some caption text. Falls back to the script guess above when the
  // detector is missing or its model isn't available yet, so auto mode never blocks recording.
  async function detectLanguage(text) {
    const s = String(text || "").trim();
    if (!s) return "en";
    if (hasDetector()) {
      try {
        const results = await (await getDetector()).detect(s);
        const top = Array.isArray(results) ? results[0] : null;
        const code = top && normalizedLanguage(top.detectedLanguage);
        if (code && (!top.confidence || top.confidence >= 0.3)) return code;
      } catch {}
    }
    return guessLanguage(s);
  }

  return { LANGUAGES, languageOf, languageName, isLanguage, normalizedLanguage,
    hasTranslator, hasDetector, availability, getTranslator, getDetector, detectLanguage, guessLanguage };
})();
