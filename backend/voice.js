require("./env");
const { execFile, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

let _activeVoiceEngine = "Fish Audio Cloned (s2.1-pro-free)";
let _isMuted = false;

function getActiveVoiceEngine() {
  return _isMuted ? "Muted (Text Only)" : _activeVoiceEngine;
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

async function synthesizeFishAudio(text) {
  const apiKey = (process.env.FISH_API_KEY || process.env.FISH_AUDIO_API_KEY || "").trim();
  const voiceId = (process.env.FISH_VOICE_ID || process.env.FISH_AUDIO_VOICE_ID || "").trim();
  const clean = cleanTextForSpeech(text);
  if (!clean) return { buffer: null, mime: null, engine: _activeVoiceEngine };
  if (!apiKey || !voiceId) {
    return { buffer: null, mime: null, engine: "Browser Speech Fallback" };
  }

  for (const modelName of ["s2.1-pro-free", "s2.1-pro"]) {
    try {
      const res = await fetch("https://api.fish.audio/v1/tts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          model: modelName,
        },
        body: JSON.stringify({
          text: clean,
          reference_id: voiceId,
          format: "mp3",
          mp3_bitrate: 128,
        }),
        signal: AbortSignal.timeout(16000),
      });

      if (res.ok) {
        const arrBuf = await res.arrayBuffer();
        const buf = Buffer.from(arrBuf);
        if (buf.length > 500) {
          _activeVoiceEngine = `Fish Audio Cloned (${modelName})`;
          return { buffer: buf, mime: "audio/mpeg", engine: _activeVoiceEngine };
        }
      } else {
        const errBody = await res.text().catch(() => "");
        console.warn(`[Voice] Fish Audio ${modelName} HTTP ${res.status}: ${errBody.slice(0, 120)}`);
      }
    } catch (err) {
      console.warn(`[Voice] Fish Audio ${modelName} error: ${err.message}`);
    }
  }

  _activeVoiceEngine = "Browser Speech Fallback";
  return { buffer: null, mime: null, engine: _activeVoiceEngine };
}

async function speakToSpeakers(text) {
  const clean = cleanTextForSpeech(text);
  if (!clean || _isMuted) return;

  const tts = await synthesizeFishAudio(clean);
  if (tts.buffer) {
    const tmpFile = path.join(os.tmpdir(), `tuin_term_${Date.now()}.mp3`);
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
  synthesizeFishAudio,
  speakToSpeakers,
  listenTerminalMic,
};
