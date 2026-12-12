require("./env");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const _activeChildProcs = new Set();
let _isSpeakingNow = false;

const FALLBACK_VOICE_ENGINE = "Windows SAPI / Browser Speech Fallback";
const ELEVENLABS_VOICE_ENGINE = "ElevenLabs Streaming Voice";
const DEFAULT_ELEVENLABS_VOICE_ID = "EXAVITQu4vr4xnSDxMaL"; // Sarah (female, soft pre-made)
const DEFAULT_ELEVENLABS_MODEL_ID = "eleven_multilingual_v2";
const ELEVENLABS_OUTPUT_FORMAT = "mp3_44100_128";

let _lastTtsFailed = false;
let _isMuted = false;

function execFileTracked(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { windowsHide: true, ...opts }, (err, stdout, stderr) => {
      _activeChildProcs.delete(child);
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
    _activeChildProcs.add(child);
  });
}

function stopTerminalAudioAndMic() {
  _isSpeakingNow = false;
  for (const child of Array.from(_activeChildProcs)) {
    try { child.kill(); } catch {}
    _activeChildProcs.delete(child);
  }
}

function isSpeakingNow() {
  return _isSpeakingNow;
}

function getElevenLabsApiKey() {
  return String(process.env.ELEVENLABS_API_KEY || "").trim();
}

function getElevenLabsVoiceId() {
  return String(process.env.ELEVENLABS_VOICE_ID || "").trim() || DEFAULT_ELEVENLABS_VOICE_ID;
}

function getElevenLabsModelId() {
  return String(process.env.ELEVENLABS_MODEL_ID || "").trim() || DEFAULT_ELEVENLABS_MODEL_ID;
}

function createElevenLabsClient() {
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) return null;
  const { ElevenLabsClient } = require("@elevenlabs/elevenlabs-js");
  const baseUrl = String(process.env.VANI_ELEVENLABS_BASE_URL || "").trim().replace(/\/+$/, "");
  return new ElevenLabsClient({
    apiKey,
    ...(baseUrl ? { environment: baseUrl } : {}),
  });
}

function getElevenLabsStreamUrl(voiceId) {
  const baseUrl =
    String(process.env.VANI_ELEVENLABS_BASE_URL || "").trim().replace(/\/+$/, "") ||
    "https://api.elevenlabs.io";
  return `${baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=${ELEVENLABS_OUTPUT_FORMAT}`;
}

function getElevenLabsTimeoutMs() {
  const configured = parseInt(process.env.VANI_ELEVENLABS_TIMEOUT_MS || "", 10);
  if (Number.isFinite(configured) && configured >= 50) {
    return configured;
  }
  return 15000;
}

function getElevenLabsRetryDelayMs() {
  const configured = parseInt(process.env.VANI_ELEVENLABS_RETRY_DELAY_MS || "", 10);
  if (Number.isFinite(configured) && configured >= 0) {
    return configured;
  }
  return 300;
}

function hasValidElevenLabsConfig() {
  const provider = String(process.env.VANI_TTS_PROVIDER || "elevenlabs").trim().toLowerCase();
  return provider === "elevenlabs" && Boolean(getElevenLabsApiKey()) && Boolean(getElevenLabsVoiceId());
}

function getValidatedElevenLabsConfig() {
  const provider = String(process.env.VANI_TTS_PROVIDER || "elevenlabs").trim().toLowerCase();
  if (provider !== "elevenlabs") {
    return { ok: false, reason: `provider '${provider}' is disabled` };
  }
  const apiKey = getElevenLabsApiKey();
  if (!apiKey) {
    return { ok: false, reason: "ELEVENLABS_API_KEY is not configured" };
  }
  const voiceId = getElevenLabsVoiceId();
  const modelId = getElevenLabsModelId();
  return { ok: true, apiKey, voiceId, modelId };
}

function getActiveVoiceEngine() {
  if (_isMuted) return "Muted (Text Only)";
  return !_lastTtsFailed && hasValidElevenLabsConfig()
    ? ELEVENLABS_VOICE_ENGINE
    : FALLBACK_VOICE_ENGINE;
}

function setMuted(muted) {
  _isMuted = Boolean(muted);
}

function isMuted() {
  return _isMuted;
}

const PROSODY_PROFILES = {
  warm: { stability: 0.44, similarity_boost: 0.80, style: 0.56, speed: 0.98 },
  soft: { stability: 0.54, similarity_boost: 0.82, style: 0.34, speed: 0.93 },
  excited: { stability: 0.34, similarity_boost: 0.78, style: 0.72, speed: 1.07 },
  thoughtful: { stability: 0.56, similarity_boost: 0.80, style: 0.28, speed: 0.92 },
  playful: { stability: 0.38, similarity_boost: 0.78, style: 0.65, speed: 1.04 },
  study: { stability: 0.62, similarity_boost: 0.82, style: 0.20, speed: 1.00 },
  neutral: { stability: 0.45, similarity_boost: 0.78, style: 0.40, speed: 1.00 },
};

const PROSODY_TAG_RX = /\[\s*(warm|excited|soft|thoughtful|playful|calm|sad|study|focused|neutral)\s*\]/gi;

function normalizeProsodyTone(rawTone = "", mood = "partner") {
  const t = String(rawTone || "").trim().toLowerCase();
  if (t === "calm" || t === "sad") return "soft";
  if (t === "focused") return "study";
  if (PROSODY_PROFILES[t]) return t;
  return String(mood || "").toLowerCase() === "study" ? "study" : "warm";
}

function inferProsodyTone(cleanText = "", mood = "partner") {
  if (String(mood || "").toLowerCase() === "study") return "study";
  const txt = String(cleanText || "").trim();
  if (!txt) return "warm";
  if (/\b(?:hmm+|uh+|wait|let me think|actually)\b|\.\.\./i.test(txt)) return "thoughtful";
  if (/!\s*$/.test(txt) && /\b(?:yay|awesome|amazing|love|so happy|excited|proud|congrats|haha|hehe)\b/i.test(txt)) {
    return "excited";
  }
  if (/\b(?:haha|hehe|tease|naughty|silly)\b/i.test(txt)) return "playful";
  if (/\b(?:sorry|miss you|tired|rest|gentle|hug|breathe|okay jaan)\b/i.test(txt)) return "soft";
  return "warm";
}

function resolveProsodyVoiceSettings(tone = "warm", mood = "partner") {
  const resolvedTone = normalizeProsodyTone(tone, mood);
  const p = PROSODY_PROFILES[resolvedTone] || PROSODY_PROFILES.neutral;
  return {
    tone: resolvedTone,
    stability: p.stability,
    similarity_boost: p.similarity_boost,
    style: p.style,
    speed: p.speed,
  };
}

function parseProsodyText(rawText, mood = "partner", explicitTone = "") {
  const input = String(rawText || "");
  let matchedTag = "";
  const matches = input.match(PROSODY_TAG_RX);
  if (matches && matches.length > 0) {
    matchedTag = matches[0].replace(/[\[\]\s]/g, "");
  }
  const cleanText = input
    .replace(PROSODY_TAG_RX, " ")
    .replace(/[—–]/g, "... ")
    .replace(/[ \t]+/g, " ")
    .trim();
  const chosenTone = explicitTone || matchedTag || inferProsodyTone(cleanText, mood);
  const voiceSettings = resolveProsodyVoiceSettings(chosenTone, mood);
  return {
    tone: voiceSettings.tone,
    cleanText,
    voiceSettings: {
      stability: voiceSettings.stability,
      similarity_boost: voiceSettings.similarity_boost,
      style: voiceSettings.style,
      speed: voiceSettings.speed,
    },
  };
}

function cleanTextForSpeech(text) {
  if (!text) return "";
  return String(text)
    .replace(PROSODY_TAG_RX, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^\)]+\)/g, "$1")
    .replace(/https?:\/\/\S+|www\.\S+/g, "link")
    .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}\uFE0F\u200D]+/gu, " ")
    .replace(/[—–]/g, "... ")
    .replace(/[#*_~>]/g, "")
    .replace(/^\s*[-+•]\s+/gm, "")
    .replace(/([a-zA-Z0-9])\r?\n+/g, "$1. ")
    .replace(/\r?\n+/g, " ")
    .replace(/([.!?]){2,}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function fallbackToLocalSpeech(reason) {
  console.warn(`[Voice] ElevenLabs TTS ${reason}; falling back to free local Windows SAPI / browser speechSynthesis.`);
  _lastTtsFailed = true;
  return { buffer: null, mime: null, engine: FALLBACK_VOICE_ENGINE };
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function trimSpeechToSentenceBoundary(text, maxChars = 1600) {
  const clean = String(text || "").trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars);
  const lastStop = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
  if (lastStop > maxChars * 0.45) {
    return slice.slice(0, lastStop + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(" ");
  return (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).trim();
}

function splitTextForTts(text, maxLen = 650) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const sentences = clean.split(/(?<=[.!?।])\s+/);
  const chunks = [];
  let cur = "";
  for (const s of sentences) {
    if (!s) continue;
    if (s.length > maxLen) {
      if (cur) {
        chunks.push(cur);
        cur = "";
      }
      for (let i = 0; i < s.length; i += maxLen) {
        chunks.push(s.slice(i, i + maxLen));
      }
      continue;
    }
    const candidate = cur ? `${cur} ${s}` : s;
    if (candidate.length <= maxLen) {
      cur = candidate;
    } else {
      if (cur) chunks.push(cur);
      cur = s;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function splitSentencesWithProsody(text, mood = "partner", explicitTone = "") {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const rawParagraphChunks = cleanTextForSpeech(
    raw.replace(PROSODY_TAG_RX, (_, tag) => `@@PROSODYTAG${String(tag).toLowerCase()}@@ `)
  );
  const rawParts = rawParagraphChunks
    .split(/(?<=[.!?।])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  let carryTone = explicitTone || "";
  const items = [];
  for (const part of rawParts) {
    let localTag = "";
    const restored = part.replace(/@@PROSODYTAG([a-z]+)@@\s*/gi, (_, tag) => {
      if (!localTag) localTag = tag;
      return `[${tag}] `;
    });
    const parsed = parseProsodyText(restored, mood, localTag || carryTone);
    if (localTag) carryTone = localTag;
    if (!parsed.cleanText) continue;
    for (const chunk of splitTextForTts(parsed.cleanText, 280)) {
      items.push({ text: chunk, tone: parsed.tone, voiceSettings: parsed.voiceSettings });
    }
  }
  return items;
}

function splitSentencesForSpeech(text, maxSentenceLen = 280) {
  const cleaned = trimSpeechToSentenceBoundary(cleanTextForSpeech(text), 1600);
  if (!cleaned) return [];
  const rawParts = cleaned
    .split(/(?<=[.!?।])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const sentences = [];
  for (const part of rawParts) {
    if (part.length <= maxSentenceLen) {
      sentences.push(part);
    } else {
      for (const piece of splitTextForTts(part, maxSentenceLen)) {
        sentences.push(piece);
      }
    }
  }
  return sentences;
}

function isRetryableElevenLabsError(err) {
  if (!err) return false;
  if (err.status === 401 || err.status === 402 || err.status === 403 || err.status === 400 || err.status === 404) {
    return false;
  }
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  if (err.status === 429 || err.status >= 500) {
    return true;
  }
  const msg = String(err.message || "").toLowerCase();
  return msg.includes("fetch failed") || msg.includes("econnreset") || msg.includes("socket") || msg.includes("etimedout");
}

async function requestElevenLabsAudioBuffer(
  textChunk,
  apiKey,
  voiceId,
  modelId = DEFAULT_ELEVENLABS_MODEL_ID,
  options = {}
) {
  const endpoint = getElevenLabsStreamUrl(voiceId);
  const prosody = parseProsodyText(textChunk, options.mood || "partner", options.tone || "");
  if (!prosody.cleanText) {
    throw new Error("Empty prosody text chunk");
  }
  const maxAttempts = 2; // Initial request + 1 fast 300ms retry on transient/timeout/429/5xx errors
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: prosody.cleanText,
          model_id: modelId,
          voice_settings: prosody.voiceSettings,
        }),
        signal: AbortSignal.timeout(getElevenLabsTimeoutMs()),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        const detail = errText ? `: ${errText.slice(0, 160)}` : "";
        const err = new Error(`HTTP ${res.status}${detail}`);
        err.status = res.status;
        throw err;
      }
      const arr = await res.arrayBuffer();
      const buffer = Buffer.from(arr);
      if (!buffer.length) {
        throw new Error("ElevenLabs returned an empty audio stream.");
      }
      return { buffer, mime: "audio/mpeg", tone: prosody.tone, voiceSettings: prosody.voiceSettings };
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts - 1 && isRetryableElevenLabsError(err)) {
        await sleepMs(getElevenLabsRetryDelayMs());
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function synthesizeElevenLabsChunk(
  textChunk,
  apiKey,
  voiceId,
  modelId = DEFAULT_ELEVENLABS_MODEL_ID,
  options = {}
) {
  try {
    return await requestElevenLabsAudioBuffer(textChunk, apiKey, voiceId, modelId, options);
  } catch (err) {
    const canTryDefaultVoice =
      process.env.VANI_DISABLE_VOICE_FALLBACK !== "1" &&
      voiceId !== DEFAULT_ELEVENLABS_VOICE_ID &&
      (err?.status === 400 || err?.status === 402 || err?.status === 404);
    if (canTryDefaultVoice) {
      console.warn(
        `[Voice] Configured ELEVENLABS_VOICE_ID '${voiceId}' unavailable (${err.message}); retrying with default pre-made voice '${DEFAULT_ELEVENLABS_VOICE_ID}'.`
      );
      return requestElevenLabsAudioBuffer(textChunk, apiKey, DEFAULT_ELEVENLABS_VOICE_ID, modelId, options);
    }
    throw err;
  }
}

async function synthesizeSpeech(text, options = {}) {
  const sentences = splitSentencesWithProsody(text, options.mood || "partner", options.tone || "");
  if (!sentences.length) return { buffer: null, mime: null, engine: getActiveVoiceEngine() };

  const cfg = getValidatedElevenLabsConfig();
  if (!cfg.ok) {
    return fallbackToLocalSpeech(cfg.reason);
  }

  try {
    const parts = new Array(sentences.length);
    for (let i = 0; i < sentences.length; i += 3) {
      const batch = sentences.slice(i, i + 3).map((chunkObj, offset) =>
        synthesizeElevenLabsChunk(chunkObj.text, cfg.apiKey, cfg.voiceId, cfg.modelId, {
          mood: options.mood || "partner",
          tone: options.tone || chunkObj.tone,
        }).then((res) => {
          parts[i + offset] = res.buffer;
        })
      );
      await Promise.all(batch);
    }
    const finalBuffer = Buffer.concat(parts);
    _lastTtsFailed = false;
    return {
      buffer: finalBuffer,
      mime: "audio/mpeg",
      engine: ELEVENLABS_VOICE_ENGINE,
      tone: sentences[0].tone,
      voiceSettings: sentences[0].voiceSettings,
    };
  } catch (err) {
    const reason = err.name === "TimeoutError" || err.name === "AbortError"
      ? "request timed out"
      : `request failed (${err.message})`;
    return fallbackToLocalSpeech(reason);
  }
}

async function playTerminalAudioBuffer(buffer, mime) {
  const extension = mime === "audio/wav" ? "wav" : "mp3";
  const tmpFile = path.join(os.tmpdir(), `vani_term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${extension}`);
  fs.writeFileSync(tmpFile, buffer);
  const escaped = tmpFile.replace(/'/g, "''");
  const psScript = [
    "Add-Type -AssemblyName PresentationCore",
    "$p = New-Object System.Windows.Media.MediaPlayer",
    `$p.Open([Uri]'${escaped}')`,
    "$t = 0; while (-not $p.NaturalDuration.HasTimeSpan -and $t -lt 60) { Start-Sleep -Milliseconds 50; $t++ }",
    "$p.Play()",
    "$dur = if ($p.NaturalDuration.HasTimeSpan) { [int][Math]::Ceiling($p.NaturalDuration.TimeSpan.TotalMilliseconds) } else { 4000 }",
    "Start-Sleep -Milliseconds ($dur + 180)",
    "$p.Close()",
  ].join("; ");
  try {
    await execFileTracked("powershell", ["-NoProfile", "-Command", psScript], { timeout: 60000 });
  } catch {}
  try {
    fs.unlinkSync(tmpFile);
  } catch {}
}

async function playTerminalSapiFallback(text) {
  const clean = cleanTextForSpeech(text);
  if (!clean) return;
  const safeText = clean.replace(/'/g, "''");
  const sapiScript = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak('${safeText}')`;
  await execFileTracked("powershell", ["-NoProfile", "-Command", sapiScript], { timeout: 30000 }).catch(() => {});
}

async function speakToSpeakers(text) {
  const sentences = splitSentencesForSpeech(text);
  if (!sentences.length || _isMuted) return;

  _isSpeakingNow = true;
  try {
    const cfg = getValidatedElevenLabsConfig();
    if (!cfg.ok) {
      fallbackToLocalSpeech(cfg.reason);
      await playTerminalSapiFallback(sentences.join(" "));
      return;
    }

    // Pipeline: fire sentence synthesis tasks concurrently so sentence 1 plays immediately while 2..N pre-fetch
    const sentenceTasks = sentences.map((sentence) =>
      synthesizeElevenLabsChunk(sentence, cfg.apiKey, cfg.voiceId, cfg.modelId)
        .then((res) => ({ ok: true, res }))
        .catch((err) => ({ ok: false, err }))
    );

    for (let i = 0; i < sentenceTasks.length; i++) {
      if (_isMuted) break;
      const outcome = await sentenceTasks[i];
      if (!outcome.ok || !outcome.res?.buffer) {
        const reason = outcome.err?.name === "TimeoutError" || outcome.err?.name === "AbortError"
          ? "request timed out"
          : `request failed (${outcome.err?.message || "unknown error"})`;
        fallbackToLocalSpeech(reason);
        await playTerminalSapiFallback(sentences.slice(i).join(" "));
        break;
      }
      _lastTtsFailed = false;
      await playTerminalAudioBuffer(outcome.res.buffer, outcome.res.mime);
    }
  } finally {
    _isSpeakingNow = false;
  }
}

async function listenTerminalMicDetailed(timeoutSec = 10) {
  if (_isSpeakingNow) {
    return { ok: true, text: "", suppressedEcho: true, error: null };
  }
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Speech",
    "$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine",
    "$r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
    "$r.SetInputToDefaultAudioDevice()",
    `$res = $r.Recognize([TimeSpan]::FromSeconds(${timeoutSec}))`,
    "if ($res) { Write-Output $res.Text }",
    "$r.Dispose()",
  ].join("; ");
  try {
    const { stdout } = await execFileTracked("powershell", ["-NoProfile", "-Command", psScript], {
      timeout: (timeoutSec + 5) * 1000,
    });
    return { ok: true, text: stdout.trim(), suppressedEcho: false, error: null };
  } catch (err) {
    const rawMsg = String(err?.stderr || err?.message || "Speech recognizer unavailable").trim();
    return { ok: false, text: "", suppressedEcho: false, error: rawMsg.split(/\r?\n/)[0] };
  }
}

async function listenTerminalMic(timeoutSec = 10) {
  const res = await listenTerminalMicDetailed(timeoutSec);
  return res.text || "";
}

module.exports = {
  DEFAULT_ELEVENLABS_VOICE_ID,
  DEFAULT_ELEVENLABS_MODEL_ID,
  ELEVENLABS_VOICE_ENGINE,
  FALLBACK_VOICE_ENGINE,
  getActiveVoiceEngine,
  createElevenLabsClient,
  getElevenLabsStreamUrl,
  setMuted,
  isMuted,
  isSpeakingNow,
  stopTerminalAudioAndMic,
  cleanTextForSpeech,
  parseProsodyText,
  resolveProsodyVoiceSettings,
  PROSODY_PROFILES,
  splitSentencesWithProsody,
  splitSentencesForSpeech,
  synthesizeElevenLabsChunk,
  synthesizeSpeech,
  speakToSpeakers,
  listenTerminalMic,
  listenTerminalMicDetailed,
};
