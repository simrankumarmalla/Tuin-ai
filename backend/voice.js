require("./env");
const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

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
    .replace(/[#*_~>]/g, "")
    .replace(/^\s*[-+•]\s+/gm, "")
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
  for (const buf of buffers) {
    const idx = buf.indexOf(Buffer.from("data", "ascii"), 12);
    if (idx >= 12 && idx + 8 <= buf.length && buf.toString("ascii", 0, 4) === "RIFF") {
      if (!headerTemplate) {
        headerTemplate = Buffer.from(buf.subarray(0, idx + 8));
        dataChunkOffset = idx;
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

async function synthesizeSarvamChunk(textChunk, apiKey, voiceId) {
  const form = new FormData();
  form.append("text", textChunk);
  form.append("voice_id", voiceId);
  form.append("language_code", detectSarvamLanguageCode(textChunk));
  const res = await fetch("https://api.sarvam.ai/voices/clone", {
    method: "POST",
    headers: {
      "api-subscription-key": apiKey,
    },
    body: form,
    signal: AbortSignal.timeout(15000),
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
}

async function synthesizeSpeech(text) {
  const clean = cleanTextForSpeech(text);
  if (!clean) return { buffer: null, mime: null, engine: getActiveVoiceEngine() };

  const provider = String(process.env.TUIN_TTS_PROVIDER || "sarvam").trim().toLowerCase();
  if (provider !== "sarvam") {
    return fallbackToLocalSpeech(`provider '${provider}' is not supported`);
  }

  const apiKey = String(process.env.SARVAM_API_KEY || "").trim();
  const voiceId = String(process.env.TUIN_VOICE_ID || "").trim();
  if (!apiKey || !voiceId) {
    const missing = [
      !apiKey && "SARVAM_API_KEY",
      !voiceId && "TUIN_VOICE_ID",
    ].filter(Boolean).join(" and ");
    return fallbackToLocalSpeech(`${missing} is not configured`);
  }

  try {
    const chunks = splitTextForSarvam(clean, 900);
    const parts = [];
    let mime = "audio/wav";
    for (const chunk of chunks) {
      const part = await synthesizeSarvamChunk(chunk, apiKey, voiceId);
      parts.push(part.buffer);
      mime = part.mime || mime;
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

async function speakToSpeakers(text) {
  const clean = cleanTextForSpeech(text);
  if (!clean || _isMuted) return;

  const tts = await synthesizeSpeech(clean);
  if (tts.buffer) {
    const extension = tts.mime === "audio/wav" ? "wav" : "mp3";
    const tmpFile = path.join(os.tmpdir(), `tuin_term_${Date.now()}.${extension}`);
    fs.writeFileSync(tmpFile, tts.buffer);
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
      await execFileAsync("powershell", ["-NoProfile", "-Command", psScript], { timeout: 60000 });
    } catch {}
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
    return;
  }

  // Offline SAPI fallback
  const safeText = clean.replace(/'/g, "''");
  const sapiScript = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak('${safeText}')`;
  await execFileAsync("powershell", ["-NoProfile", "-Command", sapiScript], { timeout: 30000 }).catch(() => {});
}

async function listenTerminalMic(timeoutSec = 10) {
  const psScript = [
    "Add-Type -AssemblyName System.Speech",
    "$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine",
    "$r.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
    "$r.SetInputToDefaultAudioDevice()",
    `$res = $r.Recognize([TimeSpan]::FromSeconds(${timeoutSec}))`,
    "if ($res) { Write-Output $res.Text }",
    "$r.Dispose()",
  ].join("; ");
  try {
    const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", psScript], {
      timeout: (timeoutSec + 5) * 1000,
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

module.exports = {
  getActiveVoiceEngine,
  setMuted,
  isMuted,
  cleanTextForSpeech,
  synthesizeSpeech,
  speakToSpeakers,
  listenTerminalMic,
};
