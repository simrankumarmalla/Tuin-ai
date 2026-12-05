require("./env");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const otpDelivery = require("./otpDelivery");

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;
const MAX_FAILED_ATTEMPTS = 5;
const BASE_LOCKOUT_MS = 30 * 1000;
const MAX_LOCKOUT_MS = 5 * 60 * 1000;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const FACE_DESCRIPTOR_LENGTH = 128;
const DEFAULT_FACE_THRESHOLD = 0.48;
const OTP_MAX_ATTEMPTS = 3;
const _pendingOtpByAuthPath = new Map();

function getOtpTtlMs() {
  return Math.max(50, parseInt(process.env.TUIN_OTP_TTL_MS || String(5 * 60 * 1000), 10) || 5 * 60 * 1000);
}

function getOtpCooldownMs() {
  return Math.max(50, parseInt(process.env.TUIN_OTP_COOLDOWN_MS || String(60 * 1000), 10) || 60 * 1000);
}

function validateRecoveryEmail(raw) {
  const clean = String(raw ?? "").trim().toLowerCase();
  if (!clean) return { ok: true, value: "" };
  if (clean.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) {
    return { ok: false, error: "Please enter a valid recovery email address." };
  }
  return { ok: true, value: clean };
}

function validateRecoveryPhone(raw) {
  const cleaned = String(raw ?? "")
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, "")
    .trim()
    .replace(/[\s\-().]/g, "");
  if (!cleaned) return { ok: true, value: "" };
  if (!/^\+?\d{7,15}$/.test(cleaned)) {
    return { ok: false, error: "Phone number must contain 7 to 15 digits (optional + country code)." };
  }
  return { ok: true, value: cleaned };
}

function maskEmail(email) {
  const clean = String(email || "").trim();
  if (!clean || !clean.includes("@")) return "";
  const [local, domain] = clean.split("@");
  if (!local || !domain) return "";
  if (local.length <= 2) return `${local[0]}***@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

function maskPhone(phone) {
  const clean = String(phone || "").trim();
  if (!clean) return "";
  const hasPlus = clean.startsWith("+");
  const digits = clean.replace(/\D/g, "");
  if (digits.length < 4) return "****";
  const last4 = digits.slice(-4);
  if (hasPlus && digits.length >= 11) {
    const ccLen = digits.length - 10;
    const cc = digits.slice(0, ccLen);
    return `+${cc} ******${last4}`;
  }
  return `${hasPlus ? "+" : ""}******${last4}`;
}

function resolveRecoveryContacts(record) {
  const src = (record && (record.recoveryContacts || record.recoveryContact)) || {};
  const email = String(src.email || "").trim().toLowerCase();
  const phone = String(src.phone || "").trim();
  return { email, phone };
}

function getTuinAppDataDir() {
  if (process.env.TUIN_AUTH_FILE) {
    return path.dirname(path.resolve(process.env.TUIN_AUTH_FILE));
  }
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "TuinAI");
}

function getAuthFilePath() {
  if (process.env.TUIN_AUTH_FILE) {
    return path.resolve(process.env.TUIN_AUTH_FILE);
  }
  return path.join(getTuinAppDataDir(), "auth.json");
}

function ensureAuthDir() {
  const dir = getTuinAppDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function normalizePassword(pwd) {
  return String(pwd ?? "").normalize("NFC");
}

function normalizeRecoveryCode(code) {
  return String(code ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function normalizeSecurityAnswer(answer) {
  return String(answer ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFC");
}

function validatePasswordStrength(password) {
  const normalized = normalizePassword(password);
  const chars = Array.from(normalized);
  if (chars.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters (spaces and Unicode passphrases allowed).`,
    };
  }
  if (chars.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }
  if (normalized.trim().length === 0) {
    return {
      ok: false,
      error: "Password cannot consist solely of whitespace.",
    };
  }
  return { ok: true, value: normalized };
}

function hashSecret(normalizedValue, saltHex = null) {
  const salt = saltHex || crypto.randomBytes(16).toString("hex");
  const hash = crypto
    .scryptSync(normalizedValue, salt, 64, SCRYPT_PARAMS)
    .toString("hex");
  return { salt, hash };
}

function verifySecretHash(normalizedValue, salt, expectedHashHex) {
  if (!salt || !expectedHashHex) return false;
  const computed = crypto.scryptSync(normalizedValue, salt, 64, SCRYPT_PARAMS);
  const expected = Buffer.from(expectedHashHex, "hex");
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function generateRecoveryCode() {
  const bytes = crypto.randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return out;
}

function readAuthRecord() {
  const filePath = getAuthFilePath();
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.passwordHash || !parsed.passwordSalt) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeAuthRecord(record) {
  ensureAuthDir();
  const filePath = getAuthFilePath();
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}

function checkLockoutState(record) {
  if (!record) return { lockedOut: false, retryAfterSeconds: 0 };
  const until = Number(record.lockoutUntil || 0);
  const remainingMs = until - Date.now();
  if (remainingMs > 0) {
    return {
      lockedOut: true,
      retryAfterSeconds: Math.ceil(remainingMs / 1000),
    };
  }
  return { lockedOut: false, retryAfterSeconds: 0 };
}

function recordFailureAttempt(record) {
  const attempts = Number(record.failedAttempts || 0) + 1;
  record.failedAttempts = attempts;
  if (attempts >= MAX_FAILED_ATTEMPTS) {
    const exponent = Math.min(4, Math.floor((attempts - MAX_FAILED_ATTEMPTS) / MAX_FAILED_ATTEMPTS));
    const durationMs = Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * Math.pow(2, exponent));
    record.lockoutUntil = Date.now() + durationMs;
  }
  writeAuthRecord(record);
  const lock = checkLockoutState(record);
  return {
    failedAttempts: attempts,
    lockedOut: lock.lockedOut,
    retryAfterSeconds: lock.retryAfterSeconds,
  };
}

function clearFailures(record) {
  if (record.failedAttempts || record.lockoutUntil) {
    record.failedAttempts = 0;
    record.lockoutUntil = 0;
    writeAuthRecord(record);
  }
}

function isConfigured() {
  return readAuthRecord() !== null;
}

function validateFaceDescriptor(rawVec) {
  if (!rawVec || (typeof rawVec !== "object")) {
    return { ok: false, error: "Face descriptor must be a 128-element numeric array." };
  }
  const arr = Array.isArray(rawVec)
    ? rawVec
    : ArrayBuffer.isView(rawVec)
      ? Array.from(rawVec)
      : null;
  if (!arr || arr.length !== FACE_DESCRIPTOR_LENGTH) {
    return {
      ok: false,
      error: `Face descriptor must contain exact ${FACE_DESCRIPTOR_LENGTH} floats.`,
    };
  }
  const clean = new Array(FACE_DESCRIPTOR_LENGTH);
  let normSq = 0;
  for (let i = 0; i < FACE_DESCRIPTOR_LENGTH; i++) {
    const val = Number(arr[i]);
    if (!Number.isFinite(val) || Math.abs(val) > 10) {
      return { ok: false, error: `Invalid float at descriptor index ${i}.` };
    }
    clean[i] = val;
    normSq += val * val;
  }
  if (Math.sqrt(normSq) < 0.001) {
    return { ok: false, error: "Degenerate all-zero face descriptor rejected." };
  }
  return { ok: true, value: clean };
}

function euclideanDistance(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length !== vecB.length) {
    return Infinity;
  }
  let sum = 0;
  for (let i = 0; i < vecA.length; i++) {
    const diff = vecA[i] - vecB[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

function isFaceEnrolled() {
  const record = readAuthRecord();
  return Boolean(
    record &&
      record.faceAuth &&
      record.faceAuth.enabled === true &&
      Array.isArray(record.faceAuth.descriptor) &&
      record.faceAuth.descriptor.length === FACE_DESCRIPTOR_LENGTH
  );
}

function getAuthStatus() {
  const record = readAuthRecord();
  const otpDeliveryInfo = {
    emailConfigured: otpDelivery.isEmailDeliveryConfigured(),
    phoneConfigured: otpDelivery.isSmsDeliveryConfigured(),
  };
  if (!record) {
    return {
      configured: false,
      hasPassword: false,
      hasFaceId: false,
      faceEnrolledAt: null,
      lockedOut: false,
      retryAfterSeconds: 0,
      failedAttempts: 0,
      hasSecurityQuestion: false,
      securityQuestion: "",
      hasRecoveryEmail: false,
      hasRecoveryPhone: false,
      maskedRecoveryEmail: "",
      maskedRecoveryPhone: "",
      otpDelivery: otpDeliveryInfo,
      authPath: getAuthFilePath(),
    };
  }
  const lock = checkLockoutState(record);
  const contacts = resolveRecoveryContacts(record);
  const hasFaceId = Boolean(
    record.faceAuth &&
      record.faceAuth.enabled === true &&
      Array.isArray(record.faceAuth.descriptor) &&
      record.faceAuth.descriptor.length === FACE_DESCRIPTOR_LENGTH
  );
  return {
    configured: true,
    hasPassword: true,
    hasFaceId,
    faceEnrolledAt: hasFaceId ? record.faceAuth.enrolledAt || null : null,
    lockedOut: lock.lockedOut,
    retryAfterSeconds: lock.retryAfterSeconds,
    failedAttempts: Number(record.failedAttempts || 0),
    hasSecurityQuestion: Boolean(record.securityQuestion && record.securityAnswerHash),
    securityQuestion: record.securityQuestion || "",
    hasRecoveryEmail: Boolean(contacts.email),
    hasRecoveryPhone: Boolean(contacts.phone),
    maskedRecoveryEmail: maskEmail(contacts.email),
    maskedRecoveryPhone: maskPhone(contacts.phone),
    otpDelivery: otpDeliveryInfo,
    authPath: getAuthFilePath(),
  };
}

function getRecoveryContacts() {
  const record = readAuthRecord();
  const contacts = resolveRecoveryContacts(record);
  return {
    email: contacts.email,
    phone: contacts.phone,
    maskedEmail: maskEmail(contacts.email),
    maskedPhone: maskPhone(contacts.phone),
    otpDelivery: {
      emailConfigured: otpDelivery.isEmailDeliveryConfigured(),
      phoneConfigured: otpDelivery.isSmsDeliveryConfigured(),
    },
  };
}

function setupPassword(password, options = {}) {
  if (isConfigured()) {
    return { ok: false, error: "Password is already configured. Please unlock or reset it." };
  }
  const check = validatePasswordStrength(password);
  if (!check.ok) return check;

  const emailCheck = validateRecoveryEmail(options.recoveryEmail || "");
  if (!emailCheck.ok) return emailCheck;
  const phoneCheck = validateRecoveryPhone(options.recoveryPhone || "");
  if (!phoneCheck.ok) return phoneCheck;

  const { salt: passwordSalt, hash: passwordHash } = hashSecret(check.value);
  const recoveryCode = generateRecoveryCode();
  const { salt: recoverySalt, hash: recoveryHash } = hashSecret(normalizeRecoveryCode(recoveryCode));

  const cleanQuestion = String(options.securityQuestion || "").trim().slice(0, 200);
  const cleanAnswer = normalizeSecurityAnswer(options.securityAnswer || "");
  if (cleanQuestion && cleanAnswer.length < 2) {
    return {
      ok: false,
      error: "Security Answer must be at least 2 characters when setting a Security Question.",
    };
  }
  let securityAnswerSalt = "";
  let securityAnswerHash = "";
  if (cleanQuestion && cleanAnswer.length >= 2) {
    const qa = hashSecret(cleanAnswer);
    securityAnswerSalt = qa.salt;
    securityAnswerHash = qa.hash;
  }

  const nowIso = new Date().toISOString();
  const record = {
    version: 1,
    kdf: "scrypt",
    scryptParams: SCRYPT_PARAMS,
    passwordSalt,
    passwordHash,
    recoverySalt,
    recoveryHash,
    securityQuestion: securityAnswerHash ? cleanQuestion : "",
    securityAnswerSalt,
    securityAnswerHash,
    recoveryContacts: {
      email: emailCheck.value,
      phone: phoneCheck.value,
    },
    failedAttempts: 0,
    lockoutUntil: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  writeAuthRecord(record);
  return {
    ok: true,
    recoveryCode,
    status: getAuthStatus(),
  };
}

function updateRecoveryContacts(currentPassword, { email, phone } = {}) {
  const authCheck = verifyPassword(currentPassword);
  if (!authCheck.ok) return authCheck;

  const record = readAuthRecord();
  const existing = resolveRecoveryContacts(record);
  const nextEmailRaw = email !== undefined ? email : existing.email;
  const nextPhoneRaw = phone !== undefined ? phone : existing.phone;

  const emailCheck = validateRecoveryEmail(nextEmailRaw);
  if (!emailCheck.ok) return emailCheck;
  const phoneCheck = validateRecoveryPhone(nextPhoneRaw);
  if (!phoneCheck.ok) return phoneCheck;

  record.recoveryContacts = {
    email: emailCheck.value,
    phone: phoneCheck.value,
  };
  record.updatedAt = new Date().toISOString();
  writeAuthRecord(record);

  return {
    ok: true,
    contacts: getRecoveryContacts(),
    status: getAuthStatus(),
  };
}

async function requestPasswordResetOtp(channel = "email") {
  const record = readAuthRecord();
  if (!record) {
    return { ok: false, notConfigured: true, error: "Password has not been set up yet." };
  }
  const lock = checkLockoutState(record);
  if (lock.lockedOut) {
    return {
      ok: false,
      lockedOut: true,
      retryAfterSeconds: lock.retryAfterSeconds,
      error: `Too many failed attempts. Try again in ${lock.retryAfterSeconds}s.`,
    };
  }

  const ch = String(channel || "").trim().toLowerCase();
  if (ch !== "email" && ch !== "phone") {
    return { ok: false, error: "Recovery channel must be 'email' or 'phone'." };
  }

  const contacts = resolveRecoveryContacts(record);
  const target = ch === "email" ? contacts.email : contacts.phone;
  if (!target) {
    return {
      ok: false,
      missingContact: true,
      channel: ch,
      fallbackAvailable: true,
      error:
        ch === "email"
          ? "No registered recovery Email ID is configured yet. Use your Offline Backup Recovery Code below, or add an Email ID in Settings once unlocked."
          : "No registered recovery Phone Number is configured yet. Use your Offline Backup Recovery Code below, or add a Phone Number in Settings once unlocked.",
    };
  }

  const maskedTarget = ch === "email" ? maskEmail(target) : maskPhone(target);
  const authKey = getAuthFilePath();
  const now = Date.now();
  const existingOtp = _pendingOtpByAuthPath.get(authKey);
  if (existingOtp && now < existingOtp.expiresAt && now < existingOtp.resendAvailableAt) {
    const waitSec = Math.max(1, Math.ceil((existingOtp.resendAvailableAt - now) / 1000));
    return {
      ok: false,
      cooldownActive: true,
      retryAfterSeconds: waitSec,
      channel: ch,
      maskedTarget,
      error: `Please wait ${waitSec}s before requesting a new 6-digit code.`,
    };
  }

  const ttlMs = getOtpTtlMs();
  const cooldownMs = getOtpCooldownMs();
  const expiresMinutes = Math.max(1, Math.round(ttlMs / 60000));
  const code = crypto.randomInt(100000, 1000000).toString();

  const delivery =
    ch === "email"
      ? await otpDelivery.sendOtpEmail({ to: target, code, expiresMinutes })
      : await otpDelivery.sendOtpSms({ to: target, code, expiresMinutes });

  if (!delivery.ok) {
    return {
      ok: false,
      channel: ch,
      maskedTarget,
      gatewayNotConfigured: Boolean(delivery.gatewayNotConfigured),
      deliveryFailed: Boolean(delivery.deliveryFailed),
      fallbackAvailable: true,
      error: `${delivery.error} You can recover access offline using your 8-character Backup Recovery Code.`,
    };
  }

  const { salt: otpSalt, hash: otpHash } = hashSecret(code);
  const issuedAt = Date.now();
  _pendingOtpByAuthPath.set(authKey, {
    channel: ch,
    maskedTarget,
    otpSalt,
    otpHash,
    createdAt: issuedAt,
    expiresAt: issuedAt + ttlMs,
    resendAvailableAt: issuedAt + cooldownMs,
    attempts: 0,
  });

  return {
    ok: true,
    channel: ch,
    maskedTarget,
    expiresIn: Math.max(1, Math.round(ttlMs / 1000)),
    cooldownSeconds: Math.max(1, Math.round(cooldownMs / 1000)),
  };
}

function verifyOtpAndResetPassword({ code = "", newPassword = "" } = {}) {
  const record = readAuthRecord();
  if (!record) {
    return { ok: false, notConfigured: true, error: "Password has not been set up yet." };
  }
  const lock = checkLockoutState(record);
  if (lock.lockedOut) {
    return {
      ok: false,
      lockedOut: true,
      retryAfterSeconds: lock.retryAfterSeconds,
      error: `Too many failed attempts. Try again in ${lock.retryAfterSeconds}s.`,
    };
  }

  const normCode = String(code ?? "").replace(/[\s-]+/g, "").trim();
  if (!/^\d{6}$/.test(normCode)) {
    return { ok: false, error: "Please enter the exact 6-digit verification code." };
  }

  const strength = validatePasswordStrength(newPassword);
  if (!strength.ok) return { ...strength, validationError: true };

  const authKey = getAuthFilePath();
  const pending = _pendingOtpByAuthPath.get(authKey);
  if (!pending) {
    return {
      ok: false,
      noActiveOtp: true,
      error: "No active verification code. Request a new 6-digit code first.",
    };
  }

  if (Date.now() > pending.expiresAt) {
    _pendingOtpByAuthPath.delete(authKey);
    return {
      ok: false,
      expired: true,
      error: "Verification code expired (5-minute limit). Request a new 6-digit code.",
    };
  }

  const valid = verifySecretHash(normCode, pending.otpSalt, pending.otpHash);
  if (!valid) {
    pending.attempts += 1;
    if (pending.attempts >= OTP_MAX_ATTEMPTS) {
      _pendingOtpByAuthPath.delete(authKey);
      return {
        ok: false,
        invalidated: true,
        attemptsRemaining: 0,
        error: "Too many wrong attempts (3/3). Verification code invalidated. Please request a new code.",
      };
    }
    const left = OTP_MAX_ATTEMPTS - pending.attempts;
    return {
      ok: false,
      attemptsRemaining: left,
      error: `Incorrect 6-digit code (${left} ${left === 1 ? "attempt" : "attempts"} remaining before code invalidation).`,
    };
  }

  // Single-use invalidation immediately upon successful verification
  _pendingOtpByAuthPath.delete(authKey);

  const { salt: passwordSalt, hash: passwordHash } = hashSecret(strength.value);
  const newRecoveryCode = generateRecoveryCode();
  const { salt: recoverySalt, hash: recoveryHash } = hashSecret(normalizeRecoveryCode(newRecoveryCode));

  record.passwordSalt = passwordSalt;
  record.passwordHash = passwordHash;
  record.recoverySalt = recoverySalt;
  record.recoveryHash = recoveryHash;
  record.failedAttempts = 0;
  record.lockoutUntil = 0;
  record.updatedAt = new Date().toISOString();
  writeAuthRecord(record);

  return {
    ok: true,
    recoveryCode: newRecoveryCode,
    status: getAuthStatus(),
  };
}

function verifyPassword(password) {
  const record = readAuthRecord();
  if (!record) {
    return { ok: false, notConfigured: true, error: "Password has not been set up yet." };
  }
  const lock = checkLockoutState(record);
  if (lock.lockedOut) {
    return {
      ok: false,
      lockedOut: true,
      retryAfterSeconds: lock.retryAfterSeconds,
      failedAttempts: Number(record.failedAttempts || 0),
      error: `Too many failed attempts. Try again in ${lock.retryAfterSeconds}s.`,
    };
  }

  const normalized = normalizePassword(password);
  const valid = verifySecretHash(normalized, record.passwordSalt, record.passwordHash);
  if (!valid) {
    const fail = recordFailureAttempt(record);
    return {
      ok: false,
      lockedOut: fail.lockedOut,
      retryAfterSeconds: fail.retryAfterSeconds,
      failedAttempts: fail.failedAttempts,
      error: fail.lockedOut
        ? `Too many failed attempts. Locked for ${fail.retryAfterSeconds}s.`
        : `Incorrect password (${fail.failedAttempts}/${MAX_FAILED_ATTEMPTS} attempts before 30s lockout).`,
    };
  }

  clearFailures(record);
  return {
    ok: true,
    lockedOut: false,
    retryAfterSeconds: 0,
    failedAttempts: 0,
  };
}

function changePassword(oldPassword, newPassword) {
  const authCheck = verifyPassword(oldPassword);
  if (!authCheck.ok) return authCheck;

  const strength = validatePasswordStrength(newPassword);
  if (!strength.ok) return strength;

  const record = readAuthRecord();
  const { salt, hash } = hashSecret(strength.value);
  record.passwordSalt = salt;
  record.passwordHash = hash;
  record.failedAttempts = 0;
  record.lockoutUntil = 0;
  record.updatedAt = new Date().toISOString();
  writeAuthRecord(record);

  return { ok: true, status: getAuthStatus() };
}

function regenerateRecoveryCode(currentPassword, options = {}) {
  const authCheck = verifyPassword(currentPassword);
  if (!authCheck.ok) return authCheck;

  const record = readAuthRecord();
  const recoveryCode = generateRecoveryCode();
  const { salt, hash } = hashSecret(normalizeRecoveryCode(recoveryCode));
  record.recoverySalt = salt;
  record.recoveryHash = hash;

  if (options.securityQuestion !== undefined || options.securityAnswer !== undefined) {
    const cleanQuestion = String(options.securityQuestion || "").trim().slice(0, 200);
    const cleanAnswer = normalizeSecurityAnswer(options.securityAnswer || "");
    if (cleanQuestion && cleanAnswer.length >= 2) {
      const qa = hashSecret(cleanAnswer);
      record.securityQuestion = cleanQuestion;
      record.securityAnswerSalt = qa.salt;
      record.securityAnswerHash = qa.hash;
    } else if (!cleanQuestion && !cleanAnswer) {
      record.securityQuestion = "";
      record.securityAnswerSalt = "";
      record.securityAnswerHash = "";
    }
  }

  record.updatedAt = new Date().toISOString();
  writeAuthRecord(record);
  return { ok: true, recoveryCode, status: getAuthStatus() };
}

function updateSecurityQuestion(currentPassword, securityQuestion, securityAnswer) {
  const authCheck = verifyPassword(currentPassword);
  if (!authCheck.ok) return authCheck;

  const cleanQuestion = String(securityQuestion || "").trim().slice(0, 200);
  const cleanAnswer = normalizeSecurityAnswer(securityAnswer || "");
  if (!cleanQuestion || cleanAnswer.length < 2) {
    return {
      ok: false,
      error: "Provide both a security question and an answer of at least 2 characters.",
    };
  }

  const record = readAuthRecord();
  const qa = hashSecret(cleanAnswer);
  record.securityQuestion = cleanQuestion;
  record.securityAnswerSalt = qa.salt;
  record.securityAnswerHash = qa.hash;
  record.updatedAt = new Date().toISOString();
  writeAuthRecord(record);

  return { ok: true, securityQuestion: cleanQuestion, status: getAuthStatus() };
}

function recoverWithProof({ recoveryCode = "", securityAnswer = "", newPassword = "" }) {
  const record = readAuthRecord();
  if (!record) {
    return { ok: false, notConfigured: true, error: "Password has not been set up yet." };
  }
  const lock = checkLockoutState(record);
  if (lock.lockedOut) {
    return {
      ok: false,
      lockedOut: true,
      retryAfterSeconds: lock.retryAfterSeconds,
      failedAttempts: Number(record.failedAttempts || 0),
      error: `Too many failed attempts. Try again in ${lock.retryAfterSeconds}s.`,
    };
  }

  const strength = validatePasswordStrength(newPassword);
  if (!strength.ok) return strength;

  const normCode = normalizeRecoveryCode(recoveryCode);
  const normAns = normalizeSecurityAnswer(securityAnswer);

  let verified = false;
  if (normCode && record.recoverySalt && record.recoveryHash) {
    verified = verifySecretHash(normCode, record.recoverySalt, record.recoveryHash);
  }
  if (!verified && normAns && record.securityAnswerSalt && record.securityAnswerHash) {
    verified = verifySecretHash(normAns, record.securityAnswerSalt, record.securityAnswerHash);
  }

  if (!verified) {
    const fail = recordFailureAttempt(record);
    return {
      ok: false,
      lockedOut: fail.lockedOut,
      retryAfterSeconds: fail.retryAfterSeconds,
      failedAttempts: fail.failedAttempts,
      error: fail.lockedOut
        ? `Too many failed recovery attempts. Locked for ${fail.retryAfterSeconds}s.`
        : "Recovery code or security question answer did not match.",
    };
  }

  const { salt: passwordSalt, hash: passwordHash } = hashSecret(strength.value);
  const newRecoveryCode = generateRecoveryCode();
  const { salt: recoverySalt, hash: recoveryHash } = hashSecret(normalizeRecoveryCode(newRecoveryCode));

  record.passwordSalt = passwordSalt;
  record.passwordHash = passwordHash;
  record.recoverySalt = recoverySalt;
  record.recoveryHash = recoveryHash;
  record.failedAttempts = 0;
  record.lockoutUntil = 0;
  record.updatedAt = new Date().toISOString();
  writeAuthRecord(record);

  return {
    ok: true,
    recoveryCode: newRecoveryCode,
    status: getAuthStatus(),
  };
}

function enrollFaceDescriptor(currentPassword, rawDescriptor) {
  const pwdCheck = verifyPassword(currentPassword);
  if (!pwdCheck.ok) {
    return { ...pwdCheck, badPassword: !pwdCheck.lockedOut && !pwdCheck.notConfigured };
  }

  const vecCheck = validateFaceDescriptor(rawDescriptor);
  if (!vecCheck.ok) return vecCheck;

  const record = readAuthRecord();
  const nowIso = new Date().toISOString();
  record.faceAuth = {
    enabled: true,
    descriptor: vecCheck.value,
    enrolledAt: nowIso,
  };
  record.updatedAt = nowIso;
  writeAuthRecord(record);

  return { ok: true, status: getAuthStatus() };
}

function removeFaceDescriptor() {
  const record = readAuthRecord();
  if (!record) {
    return { ok: false, notConfigured: true, error: "Password has not been set up yet." };
  }
  if (record.faceAuth) {
    delete record.faceAuth;
    record.updatedAt = new Date().toISOString();
    writeAuthRecord(record);
  }
  return { ok: true, status: getAuthStatus() };
}

function verifyFaceDescriptor(liveDescriptor, threshold = DEFAULT_FACE_THRESHOLD, options = {}) {
  const record = readAuthRecord();
  if (!record) {
    return { ok: false, notConfigured: true, error: "Password has not been set up yet." };
  }
  const lock = checkLockoutState(record);
  if (lock.lockedOut) {
    return {
      ok: false,
      lockedOut: true,
      retryAfterSeconds: lock.retryAfterSeconds,
      failedAttempts: Number(record.failedAttempts || 0),
      error: `Too many failed attempts. Try again in ${lock.retryAfterSeconds}s.`,
    };
  }
  if (
    !record.faceAuth ||
    record.faceAuth.enabled !== true ||
    !Array.isArray(record.faceAuth.descriptor) ||
    record.faceAuth.descriptor.length !== FACE_DESCRIPTOR_LENGTH
  ) {
    return { ok: false, notEnrolled: true, error: "Face ID is not enrolled yet." };
  }

  const vecCheck = validateFaceDescriptor(liveDescriptor);
  if (!vecCheck.ok) return vecCheck;

  const distance = euclideanDistance(record.faceAuth.descriptor, vecCheck.value);
  const cutoff = Number(threshold) > 0 ? Number(threshold) : DEFAULT_FACE_THRESHOLD;

  if (distance < cutoff) {
    clearFailures(record);
    return {
      ok: true,
      matched: true,
      distance,
      threshold: cutoff,
      lockedOut: false,
      retryAfterSeconds: 0,
      failedAttempts: 0,
    };
  }

  const trackFailures = options.trackFailures !== false;
  if (trackFailures) {
    const fail = recordFailureAttempt(record);
    return {
      ok: false,
      matched: false,
      distance,
      threshold: cutoff,
      lockedOut: fail.lockedOut,
      retryAfterSeconds: fail.retryAfterSeconds,
      failedAttempts: fail.failedAttempts,
      error: fail.lockedOut
        ? `Too many unrecognized face attempts. Locked for ${fail.retryAfterSeconds}s.`
        : `Face not recognized (${fail.failedAttempts}/${MAX_FAILED_ATTEMPTS} attempts before 30s lockout).`,
    };
  }

  return {
    ok: false,
    matched: false,
    distance,
    threshold: cutoff,
    lockedOut: false,
    retryAfterSeconds: 0,
    error: "Face not recognized.",
  };
}

module.exports = {
  MIN_PASSWORD_LENGTH,
  MAX_FAILED_ATTEMPTS,
  OTP_MAX_ATTEMPTS,
  FACE_DESCRIPTOR_LENGTH,
  DEFAULT_FACE_THRESHOLD,
  getTuinAppDataDir,
  getAuthFilePath,
  isConfigured,
  isFaceEnrolled,
  getAuthStatus,
  getRecoveryContacts,
  maskEmail,
  maskPhone,
  validatePasswordStrength,
  validateRecoveryEmail,
  validateRecoveryPhone,
  validateFaceDescriptor,
  euclideanDistance,
  setupPassword,
  verifyPassword,
  changePassword,
  regenerateRecoveryCode,
  updateSecurityQuestion,
  updateRecoveryContacts,
  requestPasswordResetOtp,
  verifyOtpAndResetPassword,
  recoverWithProof,
  enrollFaceDescriptor,
  removeFaceDescriptor,
  verifyFaceDescriptor,
};
