const fs = require("fs");
const os = require("os");
const path = require("path");

const BASE_DIR = path.resolve(__dirname, "..");

function getSecureEnvDir() {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "TuinAI");
}

function getSecureEnvPath() {
  if (process.env.TUIN_ENV_FILE) {
    return path.resolve(process.env.TUIN_ENV_FILE);
  }
  return path.join(getSecureEnvDir(), ".env");
}

function parseAndApplyEnvFile(envPath) {
  if (!envPath || !fs.existsSync(envPath)) return false;
  let targetFile = envPath;
  try {
    const stat = fs.statSync(targetFile);
    if (stat.isDirectory()) {
      const nestedEnv = path.join(targetFile, ".env");
      if (fs.existsSync(nestedEnv) && fs.statSync(nestedEnv).isFile()) {
        targetFile = nestedEnv;
      } else {
        console.warn(`[ENV WARNING] Expected a .env file at '${targetFile}', but found a directory. Skipping it.`);
        return false;
      }
    } else if (!stat.isFile()) {
      return false;
    }
  } catch {
    return false;
  }
  const raw = fs.readFileSync(targetFile, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1).trim();
    }
    const voiceConfigKey = [
      "TUIN_TTS_PROVIDER",
      "SARVAM_API_KEY",
      "TUIN_VOICE_ID",
    ].includes(key);
    if (!(key in process.env) || (voiceConfigKey && !String(process.env[key] || "").trim())) {
      process.env[key] = val;
    }
  }
  return true;
}

function normalizeSmsEnvVars() {
  for (const k of ["TUIN_SMS_WEBHOOK_URL", "TUIN_SMS_API_KEY"]) {
    if (typeof process.env[k] === "string") {
      process.env[k] = process.env[k].trim();
    }
  }
}

function normalizeVoiceEnvVars() {
  for (const key of ["TUIN_TTS_PROVIDER", "SARVAM_API_KEY", "TUIN_VOICE_ID"]) {
    if (typeof process.env[key] === "string") {
      process.env[key] = process.env[key].trim();
    }
  }
  if (!process.env.TUIN_VOICE_ID) {
    process.env.TUIN_VOICE_ID = String(process.env.FISH_VOICE_ID || "").trim();
  }
}

let _warnedOneDriveEnv = false;

function loadEnv() {
  const secureEnvPath = getSecureEnvPath();
  const loadedSecure = parseAndApplyEnvFile(secureEnvPath);

  if (process.env.TUIN_ENV_FILE) {
    normalizeSmsEnvVars();
    normalizeVoiceEnvVars();
    return;
  }

  const workspaceEnvPath = path.join(BASE_DIR, ".env");
  const loadedWorkspace = parseAndApplyEnvFile(workspaceEnvPath);
  normalizeSmsEnvVars();
  normalizeVoiceEnvVars();

  if (
    loadedWorkspace &&
    !loadedSecure &&
    !_warnedOneDriveEnv &&
    BASE_DIR.toLowerCase().includes("onedrive")
  ) {
    _warnedOneDriveEnv = true;
    console.warn(
      `[SECURITY WARNING] Secrets loaded from OneDrive (${workspaceEnvPath}). Move your .env file outside OneDrive to ${secureEnvPath} for protection.`
    );
  }
}

loadEnv();

module.exports = { BASE_DIR, getSecureEnvDir, getSecureEnvPath, loadEnv };
