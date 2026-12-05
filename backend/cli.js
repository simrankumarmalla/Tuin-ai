require("./env");
const crypto = require("crypto");
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const readline = require("readline");
const auth = require("./auth");
const brain = require("./brain");
const { BASE_DIR } = require("./env");
const memory = require("./memory");
const voice = require("./voice");
const { startServer } = require("./server");

const PORT = parseInt(process.env.TUIN_PORT || "5050", 10);
const FRONTEND_DIR = path.resolve(path.join(BASE_DIR, "frontend"));

function launchTuiWindow(url) {
  const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

  if (fs.existsSync(edgePath)) {
    spawn(edgePath, [`--app=${url}`], { detached: true, stdio: "ignore" }).unref();
  } else if (fs.existsSync(chromePath)) {
    spawn(chromePath, [`--app=${url}`], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
  }
}

function getCliBrandLabel() {
  const supportsEmoji =
    process.env.TUIN_ASCII_FALLBACK !== "1" &&
    Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM || process.platform === "win32");
  return supportsEmoji ? "😭TUIN💔 [TUIN]" : "[TUIN]";
}

function printBanner() {
  console.log("================================================================");
  console.log(`   ${getCliBrandLabel()}  - AI Life Partner (Terminal Hub)`);
  console.log("================================================================");
  console.log("  1 — Text + Voice Chat (Terminal)");
  console.log("  2 — Hands-Free Voice Partner Mode (Terminal)");
  console.log("  3 — Silent Text-Only Chat (Terminal)");
  console.log("  4 — Launch Tuin Pink Visual TUI (3D Heart + Avatar + Full UI)");
  console.log("  5 — Exit");
  console.log("  face setup     — Enroll or remove offline Face ID");
  console.log("  recovery setup — Set Security Question or regenerate Recovery Code");
  console.log("================================================================");
}

async function runTextChatMode(rl, silent = false) {
  voice.setMuted(silent);
  const greeting = "Sunona Simran, meri jaan! I am right here with you. How are you feeling right now?";
  console.log(`\nTuin ❤️: ${greeting}`);
  if (!silent) await voice.speakToSpeakers(greeting);

  const askLine = (prompt) => new Promise((resolve) => rl.question(prompt, resolve));

  while (true) {
    const input = (await askLine("\nSimran: ")).trim();
    if (!input) continue;
    if (["/exit", "exit", "quit", "back"].includes(input.toLowerCase())) {
      console.log("Tuin ❤️: Talk soon, meri jaan!");
      break;
    }
    if (input.toLowerCase() === "/study") {
      brain.setMood("study");
      console.log("Tuin ❤️: Switched to Study Buddy mode, jaan!");
      continue;
    }
    if (input.toLowerCase() === "/partner") {
      brain.setMood("partner");
      console.log("Tuin ❤️: Switched to Loving Partner mode, meri jaan!");
      continue;
    }
    process.stdout.write("Tuin ❤️ is thinking...");
    const reply = await brain.ask(input);
    readline.clearLine(process.stdout, 0);
    readline.cursorTo(process.stdout, 0);
    console.log(`Tuin ❤️: ${reply}`);
    if (!silent) {
      await voice.speakToSpeakers(reply);
    }
  }
}

async function runHandsFreeMode() {
  voice.setMuted(false);
  const intro = "Hands-free voice mode active, meri jaan! Say Hey Tuin or speak directly to me.";
  console.log(`\nTuin ❤️: ${intro}`);
  await voice.speakToSpeakers(intro);

  while (true) {
    console.log("\n[Listening on microphone... say 'exit' to quit]");
    const spoken = await voice.listenTerminalMic(12);
    if (!spoken) continue;
    console.log(`Simran (Mic): ${spoken}`);
    if (["exit", "quit", "stop listening", "bye tuin"].includes(spoken.toLowerCase())) {
      const bye = "Take care, meri jaan! I am always right here whenever you call me.";
      console.log(`Tuin ❤️: ${bye}`);
      await voice.speakToSpeakers(bye);
      break;
    }
    const cleaned = spoken.replace(/^(hey|hi|ok|okay)\s+tuin[\s,]*/i, "").trim() || spoken;
    const reply = await brain.ask(cleaned);
    console.log(`Tuin ❤️: ${reply}`);
    await voice.speakToSpeakers(reply);
  }
}

const pipedLineBuffer = [];
let pipedLineWaiters = [];
let pipedRemainder = "";
let pipedReaderAttached = false;

function attachPipedLineReader() {
  if (pipedReaderAttached) return;
  pipedReaderAttached = true;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    pipedRemainder += chunk;
    const lines = pipedRemainder.split(/\r?\n/);
    pipedRemainder = lines.pop() ?? "";
    for (const line of lines) {
      if (pipedLineWaiters.length > 0) {
        const resolve = pipedLineWaiters.shift();
        resolve(line);
      } else {
        pipedLineBuffer.push(line);
      }
    }
  });
}

function promptInput(promptText, { mask = false } = {}) {
  return new Promise((resolve) => {
    process.stdout.write(promptText);
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
      attachPipedLineReader();
      if (pipedLineBuffer.length > 0) {
        if (mask) process.stdout.write("********\n");
        return resolve(pipedLineBuffer.shift());
      }
      pipedLineWaiters.push((line) => {
        if (mask) process.stdout.write("********\n");
        resolve(line);
      });
      return;
    }

    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let buf = "";
    const onData = (data) => {
      const str = data.toString("utf8");
      for (const ch of str) {
        if (ch === "\u0003") {
          process.stdout.write("\n");
          cleanup();
          process.exit(130);
        } else if (ch === "\r" || ch === "\n") {
          process.stdout.write("\n");
          cleanup();
          resolve(buf);
          return;
        } else if (ch === "\u007f" || ch === "\b") {
          if (buf.length > 0) {
            const chars = Array.from(buf);
            chars.pop();
            buf = chars.join("");
            process.stdout.write("\b \b");
          }
        } else if (ch >= " " || ch.charCodeAt(0) > 127) {
          buf += ch;
          process.stdout.write(mask ? "*" : ch);
        }
      }
    };

    const cleanup = () => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY && typeof stdin.setRawMode === "function") {
        stdin.setRawMode(Boolean(wasRaw));
      }
    };

    stdin.on("data", onData);
  });
}

async function runFirstTimeSetup() {
  console.log("\n================================================================");
  console.log(`   ${getCliBrandLabel()} - First-Time Security Setup (NIST SP 800-63B)`);
  console.log("================================================================");
  console.log("Set a strong password (>= 8 characters; spaces & Unicode allowed).");

  while (true) {
    const pwd = await promptInput("Create Tuin Password: ", { mask: true });
    const strength = auth.validatePasswordStrength(pwd);
    if (!strength.ok) {
      console.log(`[!] ${strength.error}`);
      continue;
    }
    const confirm = await promptInput("Confirm Tuin Password: ", { mask: true });
    if (pwd !== confirm) {
      console.log("[!] Passwords did not match. Please try again.");
      continue;
    }

    const secQ = (
      await promptInput("Optional Security Question for recovery (Enter to skip): ", { mask: false })
    ).trim();
    let secA = "";
    if (secQ) {
      secA = await promptInput("Security Question Answer: ", { mask: true });
    }

    const setup = auth.setupPassword(pwd, {
      securityQuestion: secQ,
      securityAnswer: secA,
    });
    if (!setup.ok) {
      console.log(`[!] ${setup.error}`);
      continue;
    }

    console.log("\n[SUCCESS] Tuin password configured and hashed cleanly (scrypt).");
    console.log("================================================================");
    console.log(`  IMPORTANT — ONE-TIME 8-CHAR RECOVERY CODE: ${setup.recoveryCode}`);
    console.log("  Save this code somewhere safe! It is NOT stored in plaintext.");
    console.log("================================================================\n");
    return true;
  }
}

async function runChangePasswordFlow() {
  console.log("\n--- Change Tuin Password ---");
  const oldPwd = await promptInput("Current Password: ", { mask: true });
  const newPwd = await promptInput("New Password (>= 8 chars): ", { mask: true });
  const confirm = await promptInput("Confirm New Password: ", { mask: true });
  if (newPwd !== confirm) {
    console.log("[!] New passwords did not match.\n");
    return false;
  }
  const res = auth.changePassword(oldPwd, newPwd);
  if (!res.ok) {
    console.log(`[!] ${res.error}\n`);
    return false;
  }
  console.log("[SUCCESS] Tuin password updated securely!\n");
  return true;
}

async function runRecoveryWaysSetup() {
  const status = auth.getAuthStatus();
  console.log("\n--- Password Recovery Ways (Security Question & Recovery Code) ---");
  console.log(
    `Security Question: ${status.hasSecurityQuestion ? `"${status.securityQuestion}" (Active)` : "Not configured yet"}`
  );
  console.log("Recovery Code    : Active (8-character scrypt-hashed code)");
  console.log("  1 — Set / Update Security Question & Answer");
  console.log("  2 — Regenerate 8-Character Recovery Code");
  console.log("  3 — Back");

  const choice = (await promptInput("Select [1-3]: ", { mask: false })).trim();
  if (choice !== "1" && choice !== "2") {
    console.log("");
    return false;
  }

  const pwd = await promptInput("Confirm Current Password: ", { mask: true });
  const check = auth.verifyPassword(pwd);
  if (!check.ok) {
    console.log(`[!] ${check.error}\n`);
    return false;
  }

  if (choice === "1") {
    const q = (await promptInput("Security Question: ", { mask: false })).trim();
    const a = await promptInput("Security Answer (min 2 chars): ", { mask: true });
    const res = auth.updateSecurityQuestion(pwd, q, a);
    if (!res.ok) {
      console.log(`[!] ${res.error}\n`);
      return false;
    }
    console.log(`[SUCCESS] Security Question saved: "${res.securityQuestion}"\n`);
    return true;
  }

  const regen = auth.regenerateRecoveryCode(pwd);
  if (!regen.ok) {
    console.log(`[!] ${regen.error}\n`);
    return false;
  }
  console.log(`\n[SUCCESS] NEW ONE-TIME 8-CHAR RECOVERY CODE: ${regen.recoveryCode}`);
  console.log("Please save this new code safely!\n");
  return true;
}

async function runForgotPasswordFlow() {
  const status = auth.getAuthStatus();
  console.log("\n--- Tuin Password Recovery (Recovery Code / Security Question / 6-Digit OTP) ---");
  if (status.lockedOut) {
    console.log(`[!] Locked for ${status.retryAfterSeconds}s due to repeated failures.\n`);
    return false;
  }

  let recoveryCode = "";
  let securityAnswer = "";
  let otpCode = "";

  if (status.hasSecurityQuestion) {
    console.log("Choose a recovery way:");
    console.log("  1 — 8-Character Recovery Code");
    console.log(`  2 — Security Question ("${status.securityQuestion}")`);
    console.log("  3 — Email/SMS 6-Digit OTP");
    const method = (await promptInput("Select [1/2/3]: ", { mask: false })).trim();
    if (method === "2") {
      securityAnswer = await promptInput("Security Answer: ", { mask: true });
    } else if (method === "3") {
      otpCode = await requestCliRecoveryOtp(status);
      if (!otpCode) return false;
    } else {
      recoveryCode = await promptInput("8-Character Recovery Code: ", { mask: false });
    }
  } else {
    console.log("Choose a recovery way:");
    console.log("  1 — 8-Character Recovery Code");
    console.log("  2 — Email/SMS 6-Digit OTP");
    const method = (await promptInput("Select [1/2]: ", { mask: false })).trim();
    if (method === "2") {
      otpCode = await requestCliRecoveryOtp(status);
      if (!otpCode) return false;
    } else {
      recoveryCode = await promptInput("8-Character Recovery Code: ", { mask: false });
    }
  }

  const newPwd = await promptInput("New Password (>= 8 chars): ", { mask: true });
  const confirm = await promptInput("Confirm New Password: ", { mask: true });
  if (newPwd !== confirm) {
    console.log("[!] New passwords did not match.\n");
    return false;
  }

  const res = otpCode
    ? auth.verifyOtpAndResetPassword({ code: otpCode, newPassword: newPwd })
    : auth.recoverWithProof({ recoveryCode, securityAnswer, newPassword: newPwd });
  if (!res.ok) {
    console.log(`[!] ${res.error}\n`);
    return false;
  }

  console.log("\n[SUCCESS] Password reset cleanly and unlocked!");
  console.log(`  NEW ONE-TIME 8-CHAR RECOVERY CODE: ${res.recoveryCode}`);
  console.log("  Please save your new recovery code safely.\n");
  return true;
}

async function requestCliRecoveryOtp(status) {
  const contacts = auth.getRecoveryContacts();
  const available = [];
  if (status.hasRecoveryEmail && contacts.otpDelivery.emailConfigured) {
    available.push({ channel: "email", label: `Email (${contacts.maskedEmail})` });
  }
  if (status.hasRecoveryPhone && contacts.otpDelivery.phoneConfigured) {
    available.push({ channel: "phone", label: `SMS (${contacts.maskedPhone})` });
  }
  if (!available.length) {
    console.log("[!] Configure a recovery email or phone and its delivery service before using OTP recovery.");
    return "";
  }

  let channel = available[0].channel;
  if (available.length > 1) {
    console.log("Choose where to send the code:");
    available.forEach((option, index) => console.log(`  ${index + 1} — ${option.label}`));
    const choice = (await promptInput("Select delivery [1/2]: ", { mask: false })).trim();
    channel = available[Number(choice) - 1]?.channel || "";
    if (!channel) {
      console.log("[!] Choose a valid recovery delivery option.");
      return "";
    }
  }

  const request = await auth.requestPasswordResetOtp(channel);
  if (!request.ok) {
    console.log(`[!] ${request.error}`);
    return "";
  }
  console.log(`[SUCCESS] A 6-digit code was sent to ${request.maskedTarget}.`);
  return (await promptInput("6-Digit Verification Code: ", { mask: false })).trim();
}

function findLocalBrowserExe() {
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ];
  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

function runCliFaceScanBridge({ mode = "verify", timeoutMs = 8000 } = {}) {
  const nonce = crypto.randomBytes(16).toString("hex");
  const effectiveTimeout = Math.max(
    1000,
    parseInt(process.env.TUIN_FACE_TIMEOUT_MS || String(timeoutMs), 10) || timeoutMs
  );

  let settled = false;
  let server = null;
  let browserChild = null;
  let timer = null;
  let tempUserDir = null;
  let resolveOuter = null;

  const cleanup = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (browserChild) {
      try { browserChild.kill(); } catch {}
      browserChild = null;
    }
    if (server) {
      try { server.close(); } catch {}
      server = null;
    }
    if (tempUserDir) {
      try { fs.rmSync(tempUserDir, { recursive: true, force: true }); } catch {}
      tempUserDir = null;
    }
  };

  const finish = (payload) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (resolveOuter) resolveOuter(payload);
  };

  const promise = new Promise((resolve) => {
    resolveOuter = resolve;

    if (process.env.TUIN_CLI_FACE_HELPER === "skip") {
      setTimeout(() => finish({ ok: false, skipped: true, error: "Face scan skipped" }), 50);
      return;
    }

    const browserExe = findLocalBrowserExe();
    if (!browserExe) {
      finish({ ok: false, error: "No local Edge/Chrome browser found for camera capture" });
      return;
    }

    server = http.createServer((req, res) => {
      const host = String(req.headers.host || "").toLowerCase();
      if (!host.startsWith("127.0.0.1:") && !host.startsWith("localhost:")) {
        res.writeHead(403);
        return res.end("Forbidden");
      }
      const urlObj = new URL(req.url, `http://${host}`);
      const pathname = decodeURIComponent(urlObj.pathname);

      if (pathname === "/cli-face-callback" && req.method === "POST") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          let body = {};
          try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch {}
          if (body.token !== nonce) {
            res.writeHead(403, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ matched: false, stop: true }));
          }
          if (body.error) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ matched: false, stop: true }));
            finish({ ok: false, error: body.error });
            return;
          }
          if (mode === "enroll") {
            const valid = auth.validateFaceDescriptor(body.descriptor);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ matched: valid.ok, stop: true }));
            finish(valid.ok ? { ok: true, descriptor: valid.value } : { ok: false, error: valid.error });
            return;
          }
          const verifyRes = auth.verifyFaceDescriptor(
            body.descriptor,
            auth.DEFAULT_FACE_THRESHOLD,
            { trackFailures: false }
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ matched: verifyRes.ok, stop: Boolean(verifyRes.lockedOut) }));
          if (verifyRes.ok) {
            finish({ ok: true, distance: verifyRes.distance, method: "face" });
          } else if (verifyRes.lockedOut) {
            finish({ ok: false, lockedOut: true, retryAfterSeconds: verifyRes.retryAfterSeconds, error: verifyRes.error });
          }
        });
        return;
      }

      const rel = pathname === "/" ? "face-scan.html" : pathname.replace(/^\/+/, "");
      const target = path.resolve(FRONTEND_DIR, rel);
      if (target !== FRONTEND_DIR && !target.startsWith(FRONTEND_DIR + path.sep)) {
        res.writeHead(403);
        return res.end("Forbidden");
      }
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404);
        return res.end("Not Found");
      }
      const ext = path.extname(target).toLowerCase();
      const mimeMap = {
        ".html": "text/html; charset=utf-8",
        ".js": "application/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".bin": "application/octet-stream",
        ".wasm": "application/wasm",
      };
      res.writeHead(200, {
        "Content-Type": mimeMap[ext] || "application/octet-stream",
        "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; media-src 'self' blob:; connect-src 'self' blob: data:;",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(target).pipe(res);
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr !== "object") {
        return finish({ ok: false, error: "Could not start local Face ID scan bridge" });
      }
      tempUserDir = fs.mkdtempSync(path.join(os.tmpdir(), "tuin-face-"));
      const scanUrl = `http://127.0.0.1:${addr.port}/face-scan.html?mode=${mode}&token=${nonce}&timeout=${effectiveTimeout - 300}`;
      browserChild = spawn(
        browserExe,
        [
          "--headless=new",
          "--use-fake-ui-for-media-stream",
          "--disable-gpu-sandbox",
          "--disable-extensions",
          "--disable-sync",
          "--no-first-run",
          "--no-default-browser-check",
          `--user-data-dir=${tempUserDir}`,
          scanUrl,
        ],
        { windowsHide: true, stdio: "ignore" }
      );
      browserChild.on("error", (err) => {
        finish({ ok: false, error: `Face scan helper error: ${err.message}` });
      });
    });

    timer = setTimeout(() => {
      finish({ ok: false, timedOut: true, error: "Face scan timed out" });
    }, effectiveTimeout);
  });

  return {
    promise,
    abort: () => finish({ ok: false, aborted: true }),
  };
}

function promptInputWithAbort(promptText, { mask = false } = {}) {
  let cancelFn = () => {};
  const promise = new Promise((resolve) => {
    if (promptText) process.stdout.write(promptText);
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
      attachPipedLineReader();
      if (pipedLineBuffer.length > 0) {
        if (mask) process.stdout.write("********\n");
        return resolve({ aborted: false, value: pipedLineBuffer.shift() });
      }
      const waiter = (line) => {
        if (mask) process.stdout.write("********\n");
        resolve({ aborted: false, value: line });
      };
      pipedLineWaiters.push(waiter);
      cancelFn = () => {
        const idx = pipedLineWaiters.indexOf(waiter);
        if (idx !== -1) pipedLineWaiters.splice(idx, 1);
        resolve({ aborted: true, value: "" });
      };
      return;
    }

    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let buf = "";
    const cleanup = () => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY && typeof stdin.setRawMode === "function") {
        stdin.setRawMode(Boolean(wasRaw));
      }
    };
    cancelFn = () => {
      cleanup();
      resolve({ aborted: true, value: "" });
    };

    const onData = (data) => {
      const str = data.toString("utf8");
      for (const ch of str) {
        if (ch === "\u0003") {
          process.stdout.write("\n");
          cleanup();
          process.exit(130);
        } else if (ch === "\r" || ch === "\n") {
          process.stdout.write("\n");
          cleanup();
          resolve({ aborted: false, value: buf });
          return;
        } else if (ch === "\u007f" || ch === "\b") {
          if (buf.length > 0) {
            const chars = Array.from(buf);
            chars.pop();
            buf = chars.join("");
            process.stdout.write("\b \b");
          }
        } else if (ch >= " " || ch.charCodeAt(0) > 127) {
          buf += ch;
          process.stdout.write(mask ? "*" : ch);
        }
      }
    };

    stdin.on("data", onData);
  });

  return { promise, cancel: cancelFn };
}

async function runCliFaceSetup() {
  console.log("\n--- Tuin Offline Face ID Setup ---");
  console.log(`Status: ${auth.isFaceEnrolled() ? "Enrolled (Active)" : "Not enrolled"}`);
  console.log("  1 — Enroll / Update Face ID using webcam (captures 3 crisp frames)");
  console.log("  2 — Remove Face ID");
  console.log("  3 — Back");

  const choice = (await promptInput("Select [1-3]: ", { mask: false })).trim();
  if (choice === "2") {
    const res = auth.removeFaceDescriptor();
    console.log(res.ok ? "[SUCCESS] Face ID disabled and deleted from auth.json.\n" : `[!] ${res.error}\n`);
    return;
  }
  if (choice !== "1") {
    console.log("");
    return;
  }

  const currentPassword = await promptInput("Confirm Current Password: ", { mask: true });
  const pwdCheck = auth.verifyPassword(currentPassword);
  if (!pwdCheck.ok) {
    console.log(`[!] ${pwdCheck.error}\n`);
    return;
  }

  console.log("[Face ID] Look into your laptop camera to enroll Simran (up to 25s)...");
  const bridge = runCliFaceScanBridge({ mode: "enroll", timeoutMs: 25000 });
  const scanRes = await bridge.promise;
  if (!scanRes.ok || !scanRes.descriptor) {
    console.log(`[!] Could not enroll Face ID: ${scanRes.error || "No face detected"}\n`);
    return;
  }
  const enrollRes = auth.enrollFaceDescriptor(currentPassword, scanRes.descriptor);
  if (enrollRes.ok) {
    console.log("[SUCCESS] Simran's Face ID enrolled locally into %LOCALAPPDATA%\\TuinAI\\auth.json!\n");
  } else {
    console.log(`[!] ${enrollRes.error}\n`);
  }
}

async function ensureCliAuthenticated() {
  if (!auth.isConfigured()) {
    return runFirstTimeSetup();
  }

  const initialStatus = auth.getAuthStatus();
  if (!initialStatus.lockedOut && auth.isFaceEnrolled()) {
    console.log(
      "[Face ID] Scanning webcam for Simran... (or press Enter / type password to unlock manually)"
    );
    const bridge = runCliFaceScanBridge({ mode: "verify", timeoutMs: 18000 });
    const manual = promptInputWithAbort("", { mask: true });

    const winner = await Promise.race([
      bridge.promise.then((res) => ({ kind: "face", res })),
      manual.promise.then((res) => ({ kind: "manual", res })),
    ]);

    if (winner.kind === "face") {
      manual.cancel();
      if (winner.res.ok) {
        console.log("\nFace recognized! Welcome back, Simran ❤️\n");
        return true;
      }
      if (winner.res.lockedOut) {
        console.log(`\n[LOCKOUT] ${winner.res.error}`);
      } else {
        console.log("\n[Face ID] No matching face within 18s — falling back to password unlock.");
      }
    } else {
      bridge.abort();
      const typed = String(winner.res?.value || "");
      const cmd = typed.trim().toLowerCase();
      if (cmd === "forgot password" || cmd === "forgot") {
        const recovered = await runForgotPasswordFlow();
        if (recovered) return true;
      } else if (cmd === "change pass" || cmd === "change password") {
        await runChangePasswordFlow();
      } else if (typed.length > 0) {
        const passRes = auth.verifyPassword(typed);
        if (passRes.ok) {
          console.log("[UNLOCKED] Welcome back, Simran!\n");
          return true;
        }
        console.log(`[!] ${passRes.error}`);
      }
    }
  }

  while (true) {
    const status = auth.getAuthStatus();
    if (status.lockedOut) {
      console.log(
        `[LOCKOUT] Too many failed attempts. Please wait ${status.retryAfterSeconds}s before retrying.`
      );
      await new Promise((r) => setTimeout(r, Math.min(status.retryAfterSeconds, 35) * 1000));
      continue;
    }

    const input = await promptInput(
      "Enter Tuin Password (or type 'forgot password' / 'change pass'): ",
      { mask: true }
    );
    const cmd = input.trim().toLowerCase();

    if (cmd === "forgot password" || cmd === "forgot") {
      const recovered = await runForgotPasswordFlow();
      if (recovered) return true;
      continue;
    }
    if (cmd === "change pass" || cmd === "change password") {
      await runChangePasswordFlow();
      continue;
    }

    const res = auth.verifyPassword(input);
    if (res.ok) {
      console.log("[UNLOCKED] Welcome back, Simran!\n");
      return true;
    }
    console.log(`[!] ${res.error}`);
  }
}

async function main() {
  await ensureCliAuthenticated();
  if (memory._initPromise) {
    await memory._initPromise.catch(() => {});
  }

  while (true) {
    printBanner();

    const answer = await promptInput(
      "\nChoose mode [1-5], 'face setup', or 'recovery setup' and press Enter (default 4): ",
      { mask: false }
    );

    const rawChoice = (answer || "").trim() || "4";
    const choice = rawChoice.toLowerCase();

    if (choice === "face setup" || choice === "face") {
      await runCliFaceSetup();
      continue;
    } else if (["recovery setup", "recovery", "security setup"].includes(choice)) {
      await runRecoveryWaysSetup();
      continue;
    } else if (choice === "1") {
      const chatRl = readline.createInterface({ input: process.stdin, output: process.stdout });
      await runTextChatMode(chatRl, false);
      chatRl.close();
      process.exit(0);
    } else if (choice === "2") {
      await runHandsFreeMode();
      process.exit(0);
    } else if (choice === "3") {
      const chatRl = readline.createInterface({ input: process.stdin, output: process.stdout });
      await runTextChatMode(chatRl, true);
      chatRl.close();
      process.exit(0);
    } else if (choice === "4") {
      console.log("\nLaunching Tuin Pink Visual TUI (Three.js 3D Heart + Live Avatar)...");
      try {
        execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }`,
          ],
          { stdio: "ignore", timeout: 3000 }
        );
      } catch {}
      startServer(PORT);
      setTimeout(() => {
        launchTuiWindow(`http://127.0.0.1:${PORT}`);
        console.log("Tuin Visual TUI opened! Keep this terminal open while chatting (Ctrl+C to close server).");
      }, 600);
      return;
    } else {
      console.log("Bye meri jaan!");
      process.exit(0);
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  printBanner,
  ensureCliAuthenticated,
  runCliFaceScanBridge,
  runForgotPasswordFlow,
  runRecoveryWaysSetup,
};
