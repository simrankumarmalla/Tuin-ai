require("./env");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const _activeChildProcs = new Set();
let _isSpeakingNow = false;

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

const FALLBACK_VOICE_ENGINE = "Windows SAPI / Browser Speech Fallback";
const SARVAM_VOICE_ENGINE = "Sarvam AI Cloned Voice";
let _lastSarvamFailed = false;
let _isMuted = false;

function hasValidSarvamConfig() {
  return (
    String(process.env.TUIN_TTS_PROVIDER || "sarvam").trim().toLowerCase() === "sarvam" &&
    Boolean(String(process.env.SARVAM_API_KEY || "").trim()) &&
    Boolean(String(process.env.TUIN_VOICE_ID || "").trim())
  );
}

function getActiveVoiceEngine() {
  if (_isMuted) return "Muted (Text Only)";
  return !_lastSarvamFailed && hasValidSarvamConfig()
    ? SARVAM_VOICE_ENGINE
    : FALLBACK_VOICE_ENGINE;
}

function setMuted(muted) {
  _isMuted = Boolean(muted);
}

function isMuted() {
  return _isMuted;
}

function cleanTextForSpeech(text) {
  if (!text) return "";
  return String(text)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^\)]+\)/g, "$1")
    .replace(/https?:\/\/\S+|www\.\S+/g, "link")
    .replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{27BF}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}\uFE0F\u200D]+/gu, " ")
    .replace(/[#*_~>]/g, "")
    .replace(/^\s*[-+•]\s+/gm, "")
    .replace(/([a-zA-Z0-9])\r?\n+/g, "$1. ")
    .replace(/\r?\n+/g, " ")
    .replace(/([.!?]){2,}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function fallbackToLocalSpeech(reason) {
  console.warn(`[Voice] Sarvam AI TTS ${reason}; falling back to free local Windows TTS/browser speechSynthesis.`);
  _lastSarvamFailed = true;
  return { buffer: null, mime: null, engine: FALLBACK_VOICE_ENGINE };
}

function decodeSarvamAudio(payload) {
  const rawAudio =
    payload?.audio_b64 ||
    (Array.isArray(payload?.audios) ? payload.audios[0] : payload?.audio);
  if (typeof rawAudio !== "string" || !rawAudio.trim()) {
    throw new Error("Sarvam AI response did not contain base64 audio.");
  }

  let encodedAudio = rawAudio.trim();
  let mime = String(payload?.mime_type || payload?.mimeType || "").trim();
  const dataUrlMatch = encodedAudio.match(/^data:([^;,]+);base64,([\s\S]*)$/i);
  if (dataUrlMatch) {
    mime = dataUrlMatch[1];
    encodedAudio = dataUrlMatch[2];
  }
  encodedAudio = encodedAudio.replace(/\s+/g, "");
  if (
    !encodedAudio ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(encodedAudio) ||
    encodedAudio.length % 4 === 1
  ) {
    throw new Error("Sarvam AI returned invalid base64 audio.");
  }

  const buffer = Buffer.from(encodedAudio, "base64");
  if (!buffer.length) {
    throw new Error("Sarvam AI returned empty audio.");
  }
  if (!/^audio\/[a-z0-9.+-]+$/i.test(mime)) {
    const isWave = buffer.length >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WAVE";
    mime = isWave ? "audio/wav" : "audio/mpeg";
  }
  return { buffer, mime };
}

function splitTextForSarvam(text, maxLen = 900) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const sentences = clean.split(/(?<=[.!?])\s+/);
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

function concatWavBuffers(buffers) {
  if (buffers.length === 1) return buffers[0];
  const pcmChunks = [];
  let headerTemplate = null;
  let dataChunkOffset = -1;
  let gapBuffer = null;
  for (let bIdx = 0; bIdx < buffers.length; bIdx++) {
    const buf = buffers[bIdx];
    const idx = buf.indexOf(Buffer.from("data", "ascii"), 12);
    if (idx >= 12 && idx + 8 <= buf.length && buf.toString("ascii", 0, 4) === "RIFF") {
      if (!headerTemplate) {
        headerTemplate = Buffer.from(buf.subarray(0, idx + 8));
        dataChunkOffset = idx;
        const byteRate = buf.length >= 32 ? buf.readUInt32LE(28) : 0;
        const blockAlign = Math.max(1, buf.length >= 34 ? buf.readUInt16LE(32) : 2);
        if (byteRate > 0) {
          const gapBytes = Math.floor((byteRate * 0.14) / blockAlign) * blockAlign;
          if (gapBytes > 0) gapBuffer = Buffer.alloc(gapBytes);
        }
      } else if (gapBuffer) {
        pcmChunks.push(gapBuffer);
      }
      const chunkLen = Math.min(buf.readUInt32LE(idx + 4), buf.length - (idx + 8));
      pcmChunks.push(buf.subarray(idx + 8, idx + 8 + chunkLen));
    } else {
      return buffers[0];
    }
  }
  const combinedPcm = Buffer.concat(pcmChunks);
  const out = Buffer.concat([headerTemplate, combinedPcm]);
  out.writeUInt32LE(out.length - 8, 4);
  out.writeUInt32LE(combinedPcm.length, dataChunkOffset + 4);
  return out;
}

function detectSarvamLanguageCode(text) {
  const configured = String(process.env.SARVAM_LANGUAGE_CODE || "").trim();
  if (configured) return configured;
  return /[\u0900-\u097F]/.test(String(text || "")) ? "hi-IN" : "en-IN";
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

function getSarvamCloneUrl() {
  return String(process.env.TUIN_SARVAM_URL || "").trim() || "https://api.sarvam.ai/voices/clone";
}

function getSarvamTimeoutMs() {
  const configured = parseInt(process.env.TUIN_SARVAM_TIMEOUT_MS || "", 10);
  if (Number.isFinite(configured) && configured >= 50) {
    return configured;
  }
  return 12000;
}

function getSarvamRetryDelayMs() {
  const configured = parseInt(process.env.TUIN_SARVAM_RETRY_DELAY_MS || "", 10);
  if (Number.isFinite(configured) && configured >= 0) {
    return configured;
  }
  return 300;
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
      for (const piece of splitTextForSarvam(part, maxSentenceLen)) {
        sentences.push(piece);
      }
    }
  }
  return sentences;
}

function isRetryableSarvamError(err) {
  if (!err) return false;
  if (err.status === 401 || err.status === 402 || err.status === 403 || err.status === 400) {
    return false;
  }
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  if (err.status === 429 || err.status === 502 || err.status === 503 || err.status === 504 || err.status >= 500) {
    return true;
  }
  const msg = String(err.message || "").toLowerCase();
  return msg.includes("fetch failed") || msg.includes("econnreset") || msg.includes("socket") || msg.includes("etimedout");
}

async function synthesizeSarvamChunk(textChunk, apiKey, voiceId) {
  const maxAttempts = 2; // Initial try + 1 fast 300ms retry on transient/502/503/504/timeout errors
  const sampleRate = String(process.env.TUIN_SARVAM_SAMPLE_RATE || "48000").trim() || "48000";
  const pace = String(process.env.TUIN_SARVAM_PACE || "1.0").trim() || "1.0";
  const endpoint = getSarvamCloneUrl();
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const form = new FormData();
    form.append("text", textChunk);
    form.append("voice_id", voiceId);
    form.append("language_code", detectSarvamLanguageCode(textChunk));
    form.append("output_audio_codec", "wav");
    form.append("speech_sample_rate", sampleRate);
    form.append("pace", pace);
    form.append("enable_vad", "true");
    form.append("enable_text_normalization", "true");
    try {
      // Omit Connection: close so Node's fetch HTTP/TLS keep-alive pool reuses connections across sentences
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "api-subscription-key": apiKey,
        },
        body: form,
        signal: AbortSignal.timeout(getSarvamTimeoutMs()),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        const detail = errText ? `: ${errText.slice(0, 140)}` : "";
        const err = new Error(`HTTP ${res.status}${detail}`);
        err.status = res.status;
        throw err;
      }
      const payload = await res.json();
      return decodeSarvamAudio(payload);
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts - 1 && isRetryableSarvamError(err)) {
        await sleepMs(getSarvamRetryDelayMs());
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function getValidatedSarvamConfig() {
  const provider = String(process.env.TUIN_TTS_PROVIDER || "sarvam").trim().toLowerCase();
  if (provider !== "sarvam") {
    return { ok: false, reason: `provider '${provider}' is not supported` };
  }
  const apiKey = String(process.env.SARVAM_API_KEY || "").trim();
  const voiceId = String(process.env.TUIN_VOICE_ID || "").trim();
  if (!apiKey || !voiceId) {
    const missing = [!apiKey && "SARVAM_API_KEY", !voiceId && "TUIN_VOICE_ID"].filter(Boolean).join(" and ");
    return { ok: false, reason: `${missing} is not configured` };
  }
  return { ok: true, apiKey, voiceId };
}

async function synthesizeSpeech(text) {
  const sentences = splitSentencesForSpeech(text);
  if (!sentences.length) return { buffer: null, mime: null, engine: getActiveVoiceEngine() };

  const cfg = getValidatedSarvamConfig();
  if (!cfg.ok) {
    return fallbackToLocalSpeech(cfg.reason);
  }

  try {
    const parts = new Array(sentences.length);
    let mime = "audio/wav";
    // Bounded parallel synthesis across sentences (reuse keep-alive connections)
    for (let i = 0; i < sentences.length; i += 3) {
      const batch = sentences.slice(i, i + 3).map((chunk, offset) =>
        synthesizeSarvamChunk(chunk, cfg.apiKey, cfg.voiceId).then((res) => {
          parts[i + offset] = res.buffer;
          if (res.mime) mime = res.mime;
        })
      );
      await Promise.all(batch);
    }
    const finalBuffer = mime === "audio/wav" ? concatWavBuffers(parts) : Buffer.concat(parts);
    _lastSarvamFailed = false;
    return { buffer: finalBuffer, mime, engine: SARVAM_VOICE_ENGINE };
  } catch (err) {
    const reason = err.name === "TimeoutError" || err.name === "AbortError"
      ? "request timed out"
      : `request failed (${err.message})`;
    return fallbackToLocalSpeech(reason);
  }
}

async function playTerminalAudioBuffer(buffer, mime) {
  const extension = mime === "audio/wav" ? "wav" : "mp3";
  const tmpFile = path.join(os.tmpdir(), `tuin_term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${extension}`);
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
    const cfg = getValidatedSarvamConfig();
    if (!cfg.ok) {
      fallbackToLocalSpeech(cfg.reason);
      await playTerminalSapiFallback(sentences.join(" "));
      return;
    }

    // Pipeline: fire synthesis tasks concurrently so sentence 1 plays as soon as ready while sentences 2..N pre-fetch
    const sentenceTasks = sentences.map((sentence) =>
      synthesizeSarvamChunk(sentence, cfg.apiKey, cfg.voiceId)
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
      _lastSarvamFailed = false;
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
  getActiveVoiceEngine,
  setMuted,
  isMuted,
  isSpeakingNow,
  stopTerminalAudioAndMic,
  cleanTextForSpeech,
  splitSentencesForSpeech,
  synthesizeSarvamChunk,
  synthesizeSpeech,
  speakToSpeakers,
  listenTerminalMic,
  listenTerminalMicDetailed,
};
