(() => {
  const $ = (id) => document.getElementById(id);

  let authSessionToken = "";
  let memorySessionToken = "";
  let isSessionUnlocked = false;
  let pollTimerStarted = false;
  let hasInitialGreeting = false;
  let latestAuthStatus = {
    configured: false,
    hasSecurityQuestion: false,
    securityQuestion: "",
  };

  const ALLOWED_UPLOAD_EXTS = new Set([
    ".txt", ".md", ".js", ".py", ".html", ".css", ".json", ".pdf", ".png", ".jpg", ".jpeg", ".webp",
  ]);
  const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

  function escapeHTML(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  window.TuinSanitize = { escapeHTML };

  async function authFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (authSessionToken) {
      headers["X-Tuin-Token"] = authSessionToken;
    }
    const res = await fetch(url, Object.assign({}, options, { headers }));
    if (res.status === 403 && !url.startsWith("/api/auth/")) {
      let bodyPeek = {};
      if (url.startsWith("/api/memories")) {
        bodyPeek = await res.clone().json().catch(() => ({}));
      }
      if (bodyPeek && bodyPeek.memoryLocked) {
        memorySessionToken = "";
        if (typeof lockMemorySection === "function") {
          lockMemorySection("Memory vault locked. Please re-verify to view memories.", { notifyBackend: false });
        }
        return res;
      }
      authSessionToken = "";
      memorySessionToken = "";
      isSessionUnlocked = false;
      if (typeof showLockScreen === "function") {
        showLockScreen("unlock", "Session locked. Please re-enter your Tuin password.");
      }
    }
    return res;
  }

  async function memoryFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (memorySessionToken) {
      headers["X-Tuin-Memory-Token"] = memorySessionToken;
    }
    return authFetch(url, Object.assign({}, options, { headers }));
  }

  // Clean Vector SVG Icon Templates (zero childish emojis inside controls)
  const SVG_ICONS = {
    heart: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`,
    book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
    pause: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`,
    play: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    volumeOn: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
    volumeOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/></svg>`,
    trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`,
    eye: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
    eyeOff: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>`,
  };

  // Core DOM Elements
  const chatScroll = $("chatScroll");
  const chatDropZone = $("chatDropZone");
  const dropOverlay = $("dropOverlay");
  const entryMsg = $("entryMsg");
  const btnSend = $("btnSend");
  const btnMood = $("btnMood");
  const btnQuickApps = $("btnQuickApps");
  const btnSettings = $("btnSettings");
  const btnStopSpeaking = $("btnStopSpeaking");
  const btnUpload = $("btnUpload");
  const filePicker = $("filePicker");
  const btnVoiceToggle = $("btnVoiceToggle");
  const btnHandsFree = $("btnHandsFree");
  const attachChip = $("attachChip");
  const attachChipName = $("attachChipName");
  const btnRemoveAttach = $("btnRemoveAttach");

  // Live Voice Dock & Dual Visualizer
  const micPopup = $("micPopup");
  const micPopupStatus = $("micPopupStatus");
  const micPopupSub = $("micPopupSub");
  const micWaveBars = $("micWaveBars");
  const btnMicPause = $("btnMicPause");
  const btnMicSendNow = $("btnMicSendNow");
  const btnMicCancel = $("btnMicCancel");
  const dualAudioViz = $("dualAudioViz");
  const dualVizBars = $("dualVizBars");
  const vizStateLabel = $("vizStateLabel");

  const thinkingBar = $("thinkingBar");
  const captionWords = $("captionWords");
  const avatarStateLabel = $("avatarStateLabel");
  const brandStatus = $("brandStatus");

  const pillPing = $("pillPing");
  const pillVoice = $("pillVoice");
  const pillCloud = $("pillCloud");
  const pillBattery = $("pillBattery");

  // Hover Pill & Description Popover
  const hoverPill = $("hoverPill");
  const hoverPillInfoBtn = $("hoverPillInfoBtn");
  const hoverPillName = $("hoverPillName");
  const infoPopover = $("infoPopover");
  const infoPopoverTitle = $("infoPopoverTitle");
  const infoPopoverClose = $("infoPopoverClose");
  const infoPopoverDesc = $("infoPopoverDesc");
  const infoPopoverShortcut = $("infoPopoverShortcut");

  // Modals
  const quickAppsModal = $("quickAppsModal");
  const settingsModal = $("settingsModal");
  const tabBtnMemories = $("tabBtnMemories");
  const tabBtnSystem = $("tabBtnSystem");
  const tabBtnSecurity = $("tabBtnSecurity");
  const modalTabCaption = $("modalTabCaption");
  const tabBodyMemories = $("tabBodyMemories");
  const tabBodySystem = $("tabBodySystem");
  const tabBodySecurity = $("tabBodySecurity");
  const memShortPara = $("memShortPara");
  const memLongPara = $("memLongPara");
  const savedNotesList = $("savedNotesList");
  const entryNewMem = $("entryNewMem");
  const btnSaveMem = $("btnSaveMem");
  const sysStatsCard = $("sysStatsCard");
  const sysFeedback = $("sysFeedback");
  const sysLogsBox = $("sysLogsBox");

  const BUTTON_META = {
    refresh: {
      name: "Refresh",
      desc: "Refreshes live status, ping, cloud sync, and active panels cleanly without locking your session.",
      shortcut: "Shortcut: Ctrl+R or F5",
    },
    mood: {
      name: "Mood Switcher",
      desc: "Toggles Tuin's personality between Caring Partner mode and focused Study Buddy mode.",
    },
    quickApps: {
      name: "Quick Apps",
      desc: "Opens 1-click shortcuts to launch NxtWave, YouTube, Spotify, WhatsApp, or Calculator without extra passwords.",
    },
    settings: {
      name: "Settings & Memory",
      desc: "Opens Tuin's Settings to manage your Password, Recovery Code, Face ID, and Short/Long-Term Memories.",
    },
    stopSpeaking: {
      name: "Stop Speaking",
      desc: "Immediately stops Tuin's current voice playback and resets her avatar mouth to rest.",
      shortcut: "Shortcut: Esc",
    },
    upload: {
      name: "Upload File",
      desc: "Attaches a code file, PDF, or image to your message so Tuin can read and analyze it.",
      shortcut: "Shortcut: Ctrl+U",
    },
    voiceToggle: {
      name: "Voice Output",
      desc: "Switches Tuin's replies between spoken voice with text and silent text-only mode.",
    },
    handsFree: {
      name: "Hands-Free Mic",
      desc: "Keeps Tuin listening in the background so you can talk hands-free while still typing in the chat box.",
      shortcut: "Shortcut: Ctrl+M",
    },
    send: {
      name: "Send Message",
      desc: "Sends your typed message and any attached file to Tuin.",
      shortcut: "Shortcut: Enter",
    },
    removeAttach: {
      name: "Remove File",
      desc: "Detaches the currently selected file from your pending message.",
    },
    micPause: {
      name: "Pause / Resume Mic",
      desc: "Mutes or unmutes your microphone during a hands-free voice session without ending it.",
    },
    micSendNow: {
      name: "Send Voice Clip",
      desc: "Sends your recorded voice message to Tuin right away instead of waiting 13 seconds.",
    },
    micStop: {
      name: "End Live Voice",
      desc: "Ends the hands-free voice session cleanly while keeping text chat active.",
      shortcut: "Shortcut: Ctrl+M",
    },
    closeModal: {
      name: "Close",
      desc: "Closes the current window and returns to chat.",
      shortcut: "Shortcut: Esc",
    },
    quickAppsSection: {
      name: "Quick Apps Launcher",
      desc: "Launches supported desktop apps and websites in 1 click without extra passwords.",
    },
    appNxtwave: {
      name: "NxtWave",
      desc: "Opens the NxtWave learning portal in Google Chrome.",
    },
    appLinkedin: {
      name: "LinkedIn",
      desc: "Opens LinkedIn in Google Chrome.",
    },
    appInstagram: {
      name: "Instagram",
      desc: "Opens Instagram in Google Chrome.",
    },
    appGithub: {
      name: "GitHub",
      desc: "Opens your GitHub profile in Google Chrome.",
    },
    appGmail: {
      name: "Gmail",
      desc: "Opens Gmail in Google Chrome.",
    },
    appSpeedtest: {
      name: "Speedtest",
      desc: "Opens Speedtest in Google Chrome to check internet speed.",
    },
    appAntigravity: {
      name: "Antigravity IDE",
      desc: "Launches the Antigravity IDE desktop app.",
    },
    appChrome: {
      name: "Google Chrome",
      desc: "Launches Google Chrome browser.",
    },
    appEdge: {
      name: "Microsoft Edge",
      desc: "Launches Microsoft Edge browser.",
    },
    appBrave: {
      name: "Brave Browser",
      desc: "Launches Brave Browser.",
    },
    appTerminal: {
      name: "Windows Terminal",
      desc: "Opens Windows Terminal for command-line work.",
    },
    appPowershell: {
      name: "PowerShell",
      desc: "Opens an interactive PowerShell console window.",
    },
    appCalculator: {
      name: "Calculator",
      desc: "Launches the Windows Calculator app.",
    },
    appCamera: {
      name: "Camera",
      desc: "Opens the Windows Camera app.",
    },
    appExplorer: {
      name: "File Explorer",
      desc: "Opens Windows File Explorer to browse local folders.",
    },
    appNotepad: {
      name: "Notepad",
      desc: "Launches Windows Notepad for quick text notes.",
    },
    appPaint: {
      name: "Paint",
      desc: "Launches Microsoft Paint for quick sketches and edits.",
    },
    appPhotos: {
      name: "Photos",
      desc: "Opens the Windows Photos viewer app.",
    },
    appSnippingtool: {
      name: "Snipping Tool",
      desc: "Opens Windows Snipping Tool to capture screen screenshots.",
    },
    appSettings: {
      name: "Windows Settings",
      desc: "Opens Windows 11 system Settings.",
    },
    appStore: {
      name: "Microsoft Store",
      desc: "Opens the Microsoft Store app.",
    },
    appTodo: {
      name: "Microsoft To Do",
      desc: "Opens Microsoft To Do to manage your tasks and reminders.",
    },
    appWeather: {
      name: "Weather",
      desc: "Opens the Windows Weather app.",
    },
    appLenovovantage: {
      name: "Lenovo Vantage",
      desc: "Launches Lenovo Vantage for hardware, battery, and cooling settings.",
    },
    appNahimic: {
      name: "Nahimic",
      desc: "Opens Nahimic audio tuning and speaker controls.",
    },
    appHillclimbracing: {
      name: "Hill Climb Racing",
      desc: "Launches Hill Climb Racing game.",
    },
    headerLock: {
      name: "Lock / Logout",
      desc: "Locks Tuin immediately and revokes the active session token.",
    },
    exportBackup: {
      name: "Export Memory Backup",
      desc: "Downloads a JSON backup copy of all your memories and notes.",
    },
    lockMemory: {
      name: "Lock Memory",
      desc: "Immediately re-locks the Memory section and revokes memory access.",
    },
    appSpotify: {
      name: "Open Spotify",
      desc: "Launches the Spotify desktop app or opens Spotify Web in your browser.",
    },
    appYoutube: {
      name: "Open YouTube",
      desc: "Opens YouTube in Google Chrome.",
    },
    appWhatsapp: {
      name: "Open WhatsApp",
      desc: "Opens WhatsApp Desktop or WhatsApp Web in your browser.",
    },
    appVscode: {
      name: "Open VS Code",
      desc: "Launches Visual Studio Code.",
    },
    pillPing: {
      name: "Live Latency Ping",
      desc: "Shows live round-trip network latency in milliseconds.",
    },
    pillVoice: {
      name: "Voice Status",
      desc: "Shows whether Tuin replies with spoken audio or silent text.",
    },
    pillCloud: {
      name: "Cloud Memory Sync",
      desc: "Shows whether lifetime cloud memory is synced or running locally.",
    },
    pillBattery: {
      name: "Laptop Battery",
      desc: "Displays your laptop's battery percentage and charging status.",
    },
    tabMemories: {
      name: "Personal Memories",
      desc: "Shows recent chats and lifetime memories formatted as readable paragraphs.",
    },
    tabSystem: {
      name: "System & Controls",
      desc: "Displays system stats, mic/voice diagnostics, and recent executed desktop or web actions.",
    },
    tabSecurity: {
      name: "Password & Security",
      desc: "Updates your Tuin password, recovery code, security question, and offline Face ID.",
    },
    saveMemory: {
      name: "Remember Forever",
      desc: "Saves a new personal note into Tuin's long-term memory.",
    },
    forgetMemory: {
      name: "Forget Note",
      desc: "Deletes this saved note permanently from memory.",
    },
    sysTestMic: {
      name: "Test Mic",
      desc: "Checks browser microphone permission and audio input readiness.",
    },
    sysTestVoice: {
      name: "Test Voice",
      desc: "Plays a short audio sample to verify Tuin's voice output.",
    },
    sysFixSpotify: {
      name: "Fix Spotify",
      desc: "Closes hung Spotify background processes on Windows.",
    },
    sysClearChat: {
      name: "Clear Chat",
      desc: "Clears visible chat messages and resets the active session history.",
    },
  };

  // App State
  let currentMood = "study";
  let isMuted = false;
  let thinkingCount = 0;
  let attachedFile = null;

  // Serial Turn Queue (guarantees typed & voice messages never collide)
  let turnQueueTail = Promise.resolve();
  function enqueueTurn(taskFn) {
    const next = turnQueueTail.then(taskFn, taskFn);
    turnQueueTail = next.catch(() => {});
    return next;
  }

  // Audio + Web Audio Analyser State
  let audioCtx = null;
  let currentAudio = null;
  let holdEndTimer = null;
  let holdEndRaf = null;
  let analyser = null;
  let dataArray = null;
  let freqArray = null;
  let activeCaptionWords = [];
  let speechSimInterval = null;
  let simSpeakLevel = 0;

  // Calibrated Live Voice VAD State
  let handsFreeActive = false;
  let micPausedByUser = false;
  let micStream = null;
  let micAnalyser = null;
  let micTimeData = null;
  let micFreqData = null;
  let micLiveLevel = 0;
  let ambientFloor = 0.015;
  let calibratingUntil = 0;
  let calibrationSamples = [];
  let mediaRecorder = null;
  let recordedChunks = [];
  let vadRafId = null;
  let speechDetected = false;
  let consecutiveSpeechFrames = 0;
  let consecutiveBargeFrames = 0;
  let peakUtteranceRms = 0;
  let speechStartedAt = 0;
  let silenceStartedAt = 0;
  let isProcessingVoiceTurn = false;

  // Hover Pill State
  let activeTipKey = null;
  let activeHoverTarget = null;
  let hoverHideTimer = null;

  function ensureAudioUnlocked() {
    try {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
      }
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
    } catch {}
  }
  document.addEventListener("pointerdown", ensureAudioUnlocked, { passive: true });

  // -------------------------------------------------------------------------
  // Interactive Hover Pill (i | Button Name) + 200ms Persistence + Popover
  // -------------------------------------------------------------------------
  function positionFloatingBox(el, anchorRect, preferAbove = true) {
    el.style.left = "0px";
    el.style.top = "0px";
    const boxRect = el.getBoundingClientRect();
    let left = anchorRect.left + anchorRect.width / 2 - boxRect.width / 2;
    left = Math.max(10, Math.min(window.innerWidth - boxRect.width - 10, left));

    let top = preferAbove ? anchorRect.top - boxRect.height - 10 : anchorRect.bottom + 10;
    if (top < 8) top = anchorRect.bottom + 10;
    if (top + boxRect.height > window.innerHeight - 8) {
      top = Math.max(8, anchorRect.top - boxRect.height - 10);
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function showHoverPillFor(btn) {
    const key = btn?.dataset?.tip;
    const meta = key && BUTTON_META[key];
    if (!meta) return;

    clearTimeout(hoverHideTimer);
    activeTipKey = key;
    activeHoverTarget = btn;
    hoverPillName.textContent = meta.name;
    hoverPill.classList.remove("hidden");
    positionFloatingBox(hoverPill, btn.getBoundingClientRect(), true);
  }

  function scheduleHideHoverPill() {
    clearTimeout(hoverHideTimer);
    hoverHideTimer = setTimeout(() => {
      if (infoPopover.classList.contains("hidden")) {
        hoverPill.classList.add("hidden");
      }
    }, 200);
  }

  function openInfoPopoverForActive() {
    const meta = activeTipKey && BUTTON_META[activeTipKey];
    if (!meta) return;
    infoPopoverTitle.textContent = meta.name;
    infoPopoverDesc.textContent = meta.desc;
    if (meta.shortcut) {
      infoPopoverShortcut.textContent = meta.shortcut;
      infoPopoverShortcut.classList.remove("hidden");
    } else {
      infoPopoverShortcut.classList.add("hidden");
    }
    infoPopover.classList.remove("hidden");
    const anchor = hoverPill.classList.contains("hidden") && activeHoverTarget
      ? activeHoverTarget.getBoundingClientRect()
      : hoverPill.getBoundingClientRect();
    positionFloatingBox(infoPopover, anchor, anchor.top > 180);
  }

  function closeTooltips() {
    clearTimeout(hoverHideTimer);
    infoPopover.classList.add("hidden");
    hoverPill.classList.add("hidden");
  }

  document.addEventListener("pointerover", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn) showHoverPillFor(btn);
  });
  document.addEventListener("pointerout", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn && !btn.contains(e.relatedTarget)) scheduleHideHoverPill();
  });
  hoverPill.addEventListener("pointerenter", () => clearTimeout(hoverHideTimer));
  hoverPill.addEventListener("pointerleave", scheduleHideHoverPill);
  hoverPillInfoBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openInfoPopoverForActive();
  });
  infoPopoverClose.addEventListener("click", closeTooltips);
  document.addEventListener("pointerdown", (e) => {
    if (!infoPopover.classList.contains("hidden")) {
      if (!infoPopover.contains(e.target) && !hoverPill.contains(e.target)) {
        closeTooltips();
      }
    }
  });

  // -------------------------------------------------------------------------
  // Dual-State Live Audio Visualizer (60 FPS)
  // -------------------------------------------------------------------------
  function renderDualVisualizer(now) {
    requestAnimationFrame(renderDualVisualizer);
    const tuinLevel = window.tuinAudioLevel || 0;
    const audioPlaying = Boolean(currentAudio && !currentAudio.paused && !currentAudio.ended);
    const hasOutputAudio = (audioPlaying || simSpeakLevel > 0.025) && tuinLevel > 0.025;
    const isMicHearing = handsFreeActive && !micPausedByUser && !audioPlaying && speechDetected && micLiveLevel > 0.03;

    let state = "idle";
    let label = handsFreeActive
      ? (micPausedByUser ? "Mic paused" : "Live Voice listening")
      : "Ready for voice or text";
    let level = 0;

    if (hasOutputAudio) {
      state = "tuin";
      label = "Tuin is speaking";
      level = tuinLevel;
    } else if (isMicHearing) {
      state = "mic";
      label = "Hearing your voice";
      level = Math.min(1, micLiveLevel * 4.5);
    } else if (audioPlaying) {
      state = "tuin";
      label = "Tuin is speaking";
      level = 0;
    }

    dualAudioViz.setAttribute("data-state", state);
    vizStateLabel.textContent = label;

    const bars = dualVizBars.querySelectorAll(".viz-bar");
    bars.forEach((bar, i) => {
      if (level <= 0.025) {
        // Strictly flat in silence with zero phantom pulsing
        bar.style.height = "4px";
      } else {
        const wave = 0.45 + 0.55 * Math.sin(now * 0.015 + i * 0.85);
        const h = Math.max(4, Math.min(22, Math.round(4 + level * 18 * wave)));
        bar.style.height = `${h}px`;
      }
    });
  }
  requestAnimationFrame(renderDualVisualizer);

  // -------------------------------------------------------------------------
  // Chat Rendering, Captions & Playback
  // -------------------------------------------------------------------------
  let lastRenderedDateKey = null;

  function resolveMessageTimestamp(timeLabel = null, createdAt = null) {
    let dt = null;
    if (createdAt) {
      const d = new Date(createdAt);
      if (!Number.isNaN(d.getTime())) dt = d;
    }
    if (!dt && timeLabel) {
      const parsed = new Date(timeLabel);
      if (!Number.isNaN(parsed.getTime())) dt = parsed;
    }
    if (!dt) dt = new Date();

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfMsg = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
    const dayDiff = Math.round((startOfToday - startOfMsg) / 86400000);

    const dateKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    let dateLabel;
    if (dayDiff === 0) dateLabel = "Today";
    else if (dayDiff === 1) dateLabel = "Yesterday";
    else {
      dateLabel = dt.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    }

    const timeText = dt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
    return { dateKey, dateLabel, timeText };
  }

  function setTuinStatus(label) {
    brandStatus.textContent = `Tuin · ${label}`;
    avatarStateLabel.textContent = label;
  }

  function addChatBubble(sender, message, isTuin = true, timeLabel = null, createdAt = null) {
    const { dateKey, dateLabel, timeText } = resolveMessageTimestamp(timeLabel, createdAt);
    if (dateKey !== lastRenderedDateKey) {
      lastRenderedDateKey = dateKey;
      const divider = document.createElement("div");
      divider.className = "chat-date-divider";
      const pill = document.createElement("span");
      pill.textContent = dateLabel;
      divider.appendChild(pill);
      chatScroll.appendChild(divider);
    }

    const row = document.createElement("div");
    row.className = `chat-row ${isTuin ? "tuin" : "simran"}`;

    const bubble = document.createElement("div");
    bubble.className = "chat-bubble";

    const hdr = document.createElement("div");
    hdr.className = "bubble-header";
    hdr.textContent = sender;

    const body = document.createElement("div");
    body.className = "bubble-body";
    body.textContent = String(message || "").trim();

    const meta = document.createElement("div");
    meta.className = "bubble-meta";
    const tSpan = document.createElement("span");
    tSpan.textContent = timeText;
    meta.appendChild(tSpan);
    if (!isTuin) {
      const ticks = document.createElement("span");
      ticks.className = "bubble-ticks";
      ticks.textContent = "✓✓";
      meta.appendChild(ticks);
    }

    bubble.appendChild(hdr);
    bubble.appendChild(body);
    bubble.appendChild(meta);
    row.appendChild(bubble);
    chatScroll.appendChild(row);
    chatScroll.scrollTop = chatScroll.scrollHeight;
  }

  function pushThinking(delta) {
    thinkingCount = Math.max(0, thinkingCount + delta);
    const show = thinkingCount > 0;
    thinkingBar.classList.toggle("hidden", !show);
    window.tuinAvatar?.setThinking(show);
    if (show) setTuinStatus("Thinking...");
  }

  function renderCaptions(words, activeIndex) {
    captionWords.innerHTML = "";
    if (!words || words.length === 0) {
      const span = document.createElement("span");
      span.className = "word-upcoming";
      span.textContent = "Waiting for your voice, meri jaan...";
      captionWords.appendChild(span);
      return;
    }
    words.forEach((word, i) => {
      const span = document.createElement("span");
      span.textContent = word + (i < words.length - 1 ? " " : "");
      if (i < activeIndex) span.className = "word-spoken";
      else if (i === activeIndex) span.className = "word-current";
      else span.className = "word-upcoming";
      captionWords.appendChild(span);
    });
    const curEl = captionWords.querySelector(".word-current");
    if (curEl) curEl.scrollIntoView({ block: "nearest" });
  }

  function stopSpeaking() {
    if (holdEndTimer) {
      clearTimeout(holdEndTimer);
      holdEndTimer = null;
    }
    if (holdEndRaf) {
      cancelAnimationFrame(holdEndRaf);
      holdEndRaf = null;
    }
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.currentTime = 0;
      } catch {}
      currentAudio = null;
    }
    if (speechSimInterval) {
      clearInterval(speechSimInterval);
      speechSimInterval = null;
    }
    simSpeakLevel = 0;
    try {
      window.speechSynthesis?.cancel();
    } catch {}
    window.TuinLipSync?.stop();
    window.tuinAudioLevel = 0;
    window.tuinAvatar?.setSpeaking(false);
    if (activeCaptionWords.length > 0) {
      renderCaptions(activeCaptionWords, activeCaptionWords.length);
    }
    setTuinStatus(handsFreeActive ? (micPausedByUser ? "Mic Paused" : "Listening") : "Online");
  }

  function pumpAnalyser() {
    if (!currentAudio || currentAudio.paused || currentAudio.ended) {
      return;
    }
    if (window.TuinLipSync) {
      const lip = window.TuinLipSync.tick({
        audio: currentAudio,
        analyser,
        timeData: dataArray,
        freqData: freqArray,
      });
      window.tuinAudioLevel = lip.audioLevel;
    } else if (analyser && dataArray) {
      analyser.getByteTimeDomainData(dataArray);
      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const v = (dataArray[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / dataArray.length);
      window.tuinAudioLevel = rms < 0.015 ? 0 : Math.min(1, Math.pow((rms - 0.015) * 4.2, 0.78));
    }
    if (currentAudio.duration > 0 && activeCaptionWords.length > 0) {
      const prog = Math.min(1, currentAudio.currentTime / currentAudio.duration);
      const idx = Math.min(activeCaptionWords.length - 1, Math.floor(prog * activeCaptionWords.length));
      renderCaptions(activeCaptionWords, idx);
    }
    requestAnimationFrame(pumpAnalyser);
  }

  function pumpHoldTail() {
    if (!holdEndTimer) return;
    if (window.TuinLipSync) {
      const lip = window.TuinLipSync.tick({ audio: currentAudio });
      window.tuinAudioLevel = lip.audioLevel;
    }
    holdEndRaf = requestAnimationFrame(pumpHoldTail);
  }

  async function playVoiceReply(text, audioBase64 = null) {
    if (isMuted || !text) return;
    stopSpeaking();

    activeCaptionWords = String(text).trim().split(/\s+/).filter(Boolean);
    renderCaptions(activeCaptionWords, 0);

    let b64 = audioBase64;
    if (!b64) {
      try {
        const res = await authFetch("/api/speak", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        if (res.ok && res.headers.get("Content-Type")?.includes("audio")) {
          const blob = await res.blob();
          const objUrl = URL.createObjectURL(blob);
          await playAudioUrl(objUrl, () => URL.revokeObjectURL(objUrl), text);
          return;
        }
      } catch {}
    }

    if (b64) {
      await playAudioUrl(`data:audio/mpeg;base64,${b64}`, null, text);
      return;
    }

    if ("speechSynthesis" in window) {
      await new Promise((resolve) => {
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = "en-IN";
        utter.rate = 1.02;
        utter.pitch = 1.1;
        let wordPtr = 0;
        utter.onstart = () => {
          setTuinStatus("Speaking");
          window.TuinLipSync?.startUtterance(text);
          window.tuinAvatar?.setSpeaking(true);
          speechSimInterval = setInterval(() => {
            simSpeakLevel = 0.28 + Math.random() * 0.45;
            const lip = window.TuinLipSync?.tick({ simSpeechLevel: simSpeakLevel });
            window.tuinAudioLevel = lip ? lip.audioLevel : simSpeakLevel;
          }, 50);
        };
        utter.onboundary = () => {
          wordPtr = Math.min(activeCaptionWords.length - 1, wordPtr + 1);
          renderCaptions(activeCaptionWords, wordPtr);
        };
        utter.onend = () => { stopSpeaking(); resolve(); };
        utter.onerror = () => { stopSpeaking(); resolve(); };
        window.speechSynthesis.speak(utter);
      });
    } else {
      stopSpeaking();
    }
  }

  function playAudioUrl(url, onCleanup = null, spokenText = "") {
    return new Promise((resolve) => {
      if (holdEndTimer) {
        clearTimeout(holdEndTimer);
        holdEndTimer = null;
      }
      if (holdEndRaf) {
        cancelAnimationFrame(holdEndRaf);
        holdEndRaf = null;
      }
      // Pause & discard any active mic capture while Tuin speaks (echo isolation)
      if (mediaRecorder && mediaRecorder.state === "recording") {
        try {
          mediaRecorder._markDiscard?.();
          mediaRecorder.stop();
        } catch {}
      }

      const audio = new Audio(url);
      audio.preload = "auto";
      currentAudio = audio;
      try {
        ensureAudioUnlocked();
        if (audioCtx) {
          const src = audioCtx.createMediaElementSource(audio);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.45;
          dataArray = new Uint8Array(analyser.fftSize);
          freqArray = new Uint8Array(analyser.frequencyBinCount);
          src.connect(analyser);
          analyser.connect(audioCtx.destination);
        }
      } catch {}

      audio.onplay = () => {
        setTuinStatus("Speaking");
        window.TuinLipSync?.startUtterance(spokenText || activeCaptionWords.join(" "));
        window.tuinAvatar?.setSpeaking(true);
        requestAnimationFrame(pumpAnalyser);
      };
      audio.onended = () => {
        // Bind speaking state strictly to Audio.ended + 220ms hold buffer so final syllable never cuts off early
        window.TuinLipSync?.beginHoldTail();
        holdEndTimer = setTimeout(() => {
          holdEndTimer = null;
          stopSpeaking();
          if (onCleanup) onCleanup();
          resolve();
        }, 220);
        pumpHoldTail();
      };
      audio.onerror = () => {
        stopSpeaking();
        if (onCleanup) onCleanup();
        resolve();
      };

      audio.play().catch(() => {
        stopSpeaking();
        if (onCleanup) onCleanup();
        resolve();
      });
    });
  }

  // -------------------------------------------------------------------------
  // Non-Blocking Text + File Attachment + Drag-and-Drop
  // -------------------------------------------------------------------------
  function attachFileObject(file) {
    if (!file) return;
    const dotIdx = file.name.lastIndexOf(".");
    const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
    if (!ALLOWED_UPLOAD_EXTS.has(ext)) {
      addChatBubble("Tuin", `Unsupported file type '${ext || "unknown"}'. Allowed: .txt, .md, .js, .py, .html, .css, .json, .pdf, images.`, true);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      addChatBubble("Tuin", "Jaan, please choose a file smaller than 5 MB so everything stays fast and safe.", true);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const b64 = result.includes(",") ? result.split(",")[1] : "";
      attachedFile = { name: file.name, mime: file.type, dataBase64: b64 };
      attachChipName.textContent = `Attached: ${file.name}`;
      attachChip.classList.remove("hidden");
      entryMsg.focus();
    };
    reader.onerror = () => {
      addChatBubble("Tuin", "Could not read that file, jaan. Please try another file.", true);
    };
    reader.readAsDataURL(file);
  }

  function clearAttachment() {
    attachedFile = null;
    filePicker.value = "";
    attachChip.classList.add("hidden");
  }

  function sendPrompt(overrideText = null) {
    const rawText = overrideText !== null ? overrideText : entryMsg.value.trim();
    const att = attachedFile;
    if (!rawText && !att) return;

    const userText = rawText || `Please review this attached file: ${att.name}`;
    if (overrideText === null) {
      entryMsg.value = "";
      clearAttachment();
    }

    const display = att ? `${userText}\n[Attached: ${att.name}]` : userText;
    addChatBubble("Tuin's Sweetheart Simran", display, false);

    enqueueTurn(async () => {
      pushThinking(1);
      try {
        const res = await authFetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: userText,
            attachment: att,
            speak: !isMuted,
          }),
        });
        const data = await res.json();
        pushThinking(-1);
        const reply = data.reply || "I am right here with you, jaan.";
        addChatBubble("Tuin", reply, true);
        if (!isMuted) {
          await playVoiceReply(reply, data.audioBase64 || null);
        } else {
          setTuinStatus(handsFreeActive ? "Listening" : "Online");
        }
      } catch (err) {
        pushThinking(-1);
        addChatBubble("Tuin", `Something went wrong: ${err.message}`, true);
        setTuinStatus(handsFreeActive ? "Listening" : "Online");
      }
    });
  }

  btnUpload.addEventListener("click", () => {
    ensureAudioUnlocked();
    filePicker.value = "";
    filePicker.click();
  });
  btnRemoveAttach.addEventListener("click", clearAttachment);
  filePicker.addEventListener("change", () => {
    const file = filePicker.files?.[0];
    if (file) attachFileObject(file);
  });

  let dragDepth = 0;
  chatDropZone.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.remove("hidden");
  });
  chatDropZone.addEventListener("dragover", (e) => e.preventDefault());
  chatDropZone.addEventListener("dragleave", (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add("hidden");
  });
  chatDropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add("hidden");
    const file = e.dataTransfer?.files?.[0];
    if (file) attachFileObject(file);
  });

  function forceSendActiveVoice() {
    if (!handsFreeActive || micPausedByUser) return false;
    if (mediaRecorder && mediaRecorder.state === "recording") {
      mediaRecorder._markForceSend?.();
      mediaRecorder.stop();
      return true;
    }
    return false;
  }

  btnSend.addEventListener("click", () => {
    ensureAudioUnlocked();
    if (entryMsg.value.trim() || attachedFile) {
      sendPrompt();
    } else {
      forceSendActiveVoice();
    }
  });
  entryMsg.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      ensureAudioUnlocked();
      sendPrompt();
    }
  });
  btnStopSpeaking.addEventListener("click", stopSpeaking);

  // -------------------------------------------------------------------------
  // Header Controls & 4-Second Visible Mood Morph Choreography
  // -------------------------------------------------------------------------
  let isMoodMorphing = false;
  let moodMorphTimer = null;

  function launchMoodMorphAnimation(targetMood) {
    const rootEl = document.documentElement;
    const curtain = $("moodWaveCurtain");

    if (moodMorphTimer) {
      clearTimeout(moodMorphTimer);
      moodMorphTimer = null;
    }
    isMoodMorphing = true;
    btnMood.disabled = true;

    // 1. Activate @property 4000ms CSS color interpolation on root BEFORE switching mood
    rootEl.dataset.morphing = "true";
    void rootEl.offsetWidth;
    syncThemeAttributes();

    // 2. Expanding radial curtain centered cleanly on the Mood Switcher button
    if (curtain) {
      const rect = btnMood.getBoundingClientRect();
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);
      curtain.style.left = `${cx}px`;
      curtain.style.top = `${cy}px`;
      curtain.classList.remove("hidden", "is-active", "wave-to-partner", "wave-to-study");
      curtain.classList.add(targetMood === "partner" ? "wave-to-partner" : "wave-to-study");
      void curtain.offsetWidth;
      curtain.classList.add("is-active");
    }

    moodMorphTimer = setTimeout(() => {
      moodMorphTimer = null;
      isMoodMorphing = false;
      btnMood.disabled = false;
      delete rootEl.dataset.morphing;
      if (curtain) curtain.classList.add("hidden");
    }, 4000);
  }

  btnMood.addEventListener("click", async () => {
    if (isMoodMorphing) return;
    const next = currentMood === "partner" ? "study" : "partner";
    currentMood = next;
    if (currentMood === "study") {
      btnMood.innerHTML = SVG_ICONS.book;
      btnMood.classList.remove("accent");
      setTuinStatus("Study Buddy");
      addChatBubble("Tuin", "Study Buddy mode on, jaan! Share your Python code, PDFs, or topics and let us master them together.", true);
    } else {
      btnMood.innerHTML = SVG_ICONS.heart;
      btnMood.classList.add("accent");
      setTuinStatus("Partner Mode");
      addChatBubble("Tuin", "Back in Partner Mode, meri jaan! Tell me about your day.", true);
    }
    launchMoodMorphAnimation(currentMood);
    try {
      const res = await authFetch("/api/mood", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mood: next }),
      });
      const data = await res.json();
      if (data.mood && data.mood !== currentMood) {
        currentMood = data.mood;
        syncThemeAttributes();
      }
    } catch {}
  });

  btnVoiceToggle.addEventListener("click", async () => {
    ensureAudioUnlocked();
    isMuted = !isMuted;
    if (isMuted) stopSpeaking();
    try {
      await authFetch("/api/voice-toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ muted: isMuted }),
      });
    } catch {}
    if (isMuted) {
      btnVoiceToggle.innerHTML = SVG_ICONS.volumeOff;
      btnVoiceToggle.classList.add("accent");
      pillVoice.textContent = "Text Only";
      renderCaptions(["Voice", "muted,", "Text", "Only", "mode"], 4);
    } else {
      btnVoiceToggle.innerHTML = SVG_ICONS.volumeOn;
      btnVoiceToggle.classList.remove("accent");
      pillVoice.textContent = "Voice On";
      renderCaptions(["Voice", "active,", "ready", "to", "speak", "to", "you!"], 6);
    }
  });

  // -------------------------------------------------------------------------
  // Calibrated Hands-Free Voice Engine
  // - 600ms Room-Noise Calibration + Adaptive Noise Floor Tracking
  // - Speech-Band Frequency Gate (300Hz-3200Hz) prevents fan/hum false triggers
  // - Consecutive Frame Onset Debounce + Peak Validation
  // - Natural Barge-In Support (speak clearly to interrupt Tuin mid-sentence)
  // -------------------------------------------------------------------------
  function setDockState(state, title, sub, level = 0) {
    micPopup.setAttribute("data-voice-state", state);
    micPopupStatus.textContent = title;
    micPopupSub.textContent = sub;

    const bars = micWaveBars.querySelectorAll(".mic-bar");
    bars.forEach((bar, idx) => {
      if (state !== "recording" || level <= 0.025) {
        bar.style.height = "4px";
      } else {
        const wave = 0.5 + 0.5 * Math.sin(performance.now() * 0.014 + idx * 0.9);
        const h = Math.max(4, Math.min(22, Math.round(4 + level * 90 * wave)));
        bar.style.height = `${h}px`;
      }
    });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || "");
        resolve(res.includes(",") ? res.split(",")[1] : "");
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  function getSpeechBandEnergy() {
    if (!micAnalyser || !micFreqData) return 0;
    micAnalyser.getByteFrequencyData(micFreqData);
    // fftSize=512 @ 48kHz => ~93.75Hz/bin. Human voice formants occupy bins 3..34 (~280Hz..3200Hz).
    let sum = 0;
    const startBin = 3;
    const endBin = Math.min(34, micFreqData.length - 1);
    for (let i = startBin; i <= endBin; i++) sum += micFreqData[i];
    return sum / ((endBin - startBin + 1) * 255);
  }

  function processRecordedUtterance(blob, forceSend = false) {
    const minBytes = forceSend ? 400 : 2500;
    if (!handsFreeActive || !blob || blob.size < minBytes) {
      if (handsFreeActive && !currentAudio) startUtteranceRecorder();
      return;
    }

    isProcessingVoiceTurn = true;
    setDockState("calibrating", "Processing voice...", "Checking clarity; you can still type below anytime");

    enqueueTurn(async () => {
      pushThinking(1);
      try {
        const b64 = await blobToBase64(blob);
        const res = await authFetch("/api/voice-chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            audioBase64: b64,
            mimeType: blob.type || "audio/webm",
            speak: !isMuted,
          }),
        });
        const data = await res.json();
        pushThinking(-1);

        if (data.silence && !forceSend) {
          return;
        }
        if (data.heard) {
          addChatBubble("Tuin's Sweetheart Simran", data.heard, false);
        }
        const reply = data.reply || "I am right here with you, jaan.";
        addChatBubble("Tuin", reply, true);

        if (!isMuted) {
          setDockState("speaking", "Tuin is speaking", "Speak clearly anytime to interrupt, or just listen");
          await playVoiceReply(reply, data.audioBase64 || null);
        }
      } catch (err) {
        pushThinking(-1);
        addChatBubble("Tuin", `Voice chat notice: ${err.message}`, true);
      } finally {
        isProcessingVoiceTurn = false;
        if (handsFreeActive && !micPausedByUser) {
          setTimeout(() => {
            if (handsFreeActive && !micPausedByUser && !currentAudio && !isProcessingVoiceTurn) {
              setDockState("listening", "Listening", "Speak naturally. Background noise is filtered out.");
              startUtteranceRecorder();
            }
          }, 250);
        }
      }
    });
  }

  function startUtteranceRecorder() {
    if (!handsFreeActive || micPausedByUser || !micStream || isProcessingVoiceTurn || currentAudio) return;
    if (mediaRecorder && mediaRecorder.state === "recording") {
      try { mediaRecorder.stop(); } catch {}
    }

    const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
    const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";

    recordedChunks = [];
    speechDetected = false;
    let onsetActiveMs = 0;
    let totalActiveSpeechMs = 0;
    peakUtteranceRms = 0;
    speechStartedAt = 0;
    silenceStartedAt = 0;
    let lastVadTs = performance.now();
    let discardWithoutSend = false;
    let forceSendNow = false;
    const captureStartedAt = performance.now();

    mediaRecorder = chosenMime
      ? new MediaRecorder(micStream, { mimeType: chosenMime })
      : new MediaRecorder(micStream);

    mediaRecorder._markDiscard = () => { discardWithoutSend = true; };
    mediaRecorder._markForceSend = () => { forceSendNow = true; };

    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };
    const AUTO_SEND_VOICE_MS = 13000;

    mediaRecorder.onstop = () => {
      if (!handsFreeActive || discardWithoutSend) return;
      // Strict 350ms active voice energy & RMS peak filter for auto-send; immediate Send button always sends captured audio
      const validSpeech = forceSendNow || (
        speechDetected &&
        totalActiveSpeechMs >= 350 &&
        peakUtteranceRms >= Math.max(0.055, ambientFloor * 3.0)
      );
      if (!validSpeech) {
        startUtteranceRecorder();
        return;
      }
      const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || "audio/webm" });
      processRecordedUtterance(blob, forceSendNow);
    };

    mediaRecorder.start(250);
    if (vadRafId) cancelAnimationFrame(vadRafId);

    const monitorMic = () => {
      if (!handsFreeActive) return;
      vadRafId = requestAnimationFrame(monitorMic);

      const now = performance.now();
      const dt = Math.min(80, Math.max(1, now - lastVadTs));
      lastVadTs = now;

      if (micPausedByUser) {
        setDockState("paused", "Microphone paused", "Click resume to continue speaking");
        return;
      }
      if (!micAnalyser || !micTimeData) return;

      micAnalyser.getByteTimeDomainData(micTimeData);
      let sum = 0;
      for (let i = 0; i < micTimeData.length; i++) {
        const v = (micTimeData[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / micTimeData.length);
      micLiveLevel = rms;
      const vocalBand = getSpeechBandEnergy();

      // Phase 1: Initial 600ms Room-Noise Calibration
      if (now < calibratingUntil) {
        calibrationSamples.push(rms);
        setDockState("calibrating", "Calibrating room noise...", "Hold quiet briefly so background hum stays ignored");
        if (calibrationSamples.length > 0) {
          const sorted = [...calibrationSamples].sort((a, b) => a - b);
          const med = sorted[Math.floor(sorted.length * 0.5)] || 0.015;
          ambientFloor = Math.max(0.014, Math.min(0.065, med * 1.2));
        }
        return;
      }

      // Phase 2: Strict Mic Isolation while Tuin TTS audio plays (never hear self)
      if (currentAudio || isProcessingVoiceTurn) {
        return;
      }

      // Adaptive thresholds derived from calibrated ambient floor
      const startThreshold = Math.max(0.052, ambientFloor * 3.0);
      const continueThreshold = Math.max(0.032, ambientFloor * 2.0);
      const activeThreshold = speechDetected ? continueThreshold : startThreshold;
      const isHumanVoiceFrame = rms > activeThreshold && vocalBand > 0.105;

      if (!speechDetected && rms < startThreshold) {
        ambientFloor = Math.max(0.012, Math.min(0.065, ambientFloor * 0.985 + rms * 0.015));
      }

      if (isHumanVoiceFrame) {
        onsetActiveMs += dt;
        silenceStartedAt = 0;
        if (!speechDetected && onsetActiveMs >= 200) {
          speechDetected = true;
          speechStartedAt = now;
          totalActiveSpeechMs = onsetActiveMs;
          peakUtteranceRms = rms;
        } else if (speechDetected) {
          totalActiveSpeechMs += dt;
          peakUtteranceRms = Math.max(peakUtteranceRms, rms);
        }
        if (speechDetected) {
          const totalDurationMs = now - speechStartedAt;
          const secsLeft = Math.max(0, Math.ceil((AUTO_SEND_VOICE_MS - totalDurationMs) / 1000));
          setDockState(
            "recording",
            "Listening: Hearing you",
            `Click Send anytime, or auto-sending in ${secsLeft}s`,
            rms
          );
          if (totalDurationMs >= AUTO_SEND_VOICE_MS) {
            if (mediaRecorder && mediaRecorder.state === "recording") {
              mediaRecorder.stop();
            }
          }
        }
      } else {
        onsetActiveMs = Math.max(0, onsetActiveMs - dt * 1.5);
        if (speechDetected) {
          if (!silenceStartedAt) silenceStartedAt = now;
          const totalDurationMs = now - speechStartedAt;
          const secsLeft = Math.max(0, Math.ceil((AUTO_SEND_VOICE_MS - totalDurationMs) / 1000));
          setDockState(
            "recording",
            `Voice ready: sending in ${secsLeft}s`,
            "Click Send to send now, keep speaking, or wait 13s",
            rms
          );
          if (totalDurationMs >= AUTO_SEND_VOICE_MS) {
            if (mediaRecorder && mediaRecorder.state === "recording") {
              if (totalActiveSpeechMs >= 350) {
                mediaRecorder.stop();
              } else {
                mediaRecorder._markDiscard();
                mediaRecorder.stop();
                startUtteranceRecorder();
              }
            }
          }
        } else {
          setDockState("listening", "Listening", "Speak anytime. Click Send or wait 13s after speaking", 0);
          if (now - captureStartedAt > AUTO_SEND_VOICE_MS) {
            if (mediaRecorder && mediaRecorder.state === "recording") {
              mediaRecorder._markDiscard();
              mediaRecorder.stop();
              startUtteranceRecorder();
            }
          }
        }
      }
    };
    vadRafId = requestAnimationFrame(monitorMic);
  }

  function stopHandsFreeEngine() {
    handsFreeActive = false;
    micPausedByUser = false;
    isProcessingVoiceTurn = false;
    micLiveLevel = 0;
    if (vadRafId) {
      cancelAnimationFrame(vadRafId);
      vadRafId = null;
    }
    if (mediaRecorder && mediaRecorder.state === "recording") {
      try {
        mediaRecorder._markDiscard?.();
        mediaRecorder.stop();
      } catch {}
    }
    mediaRecorder = null;
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    micAnalyser = null;
    micTimeData = null;
    micFreqData = null;

    micPopup.classList.add("hidden");
    btnHandsFree.classList.remove("mic-active-ring");
    btnMicPause.innerHTML = SVG_ICONS.pause;
    setTuinStatus("Online");
  }

  async function toggleHandsFree() {
    ensureAudioUnlocked();
    if (handsFreeActive) {
      stopHandsFreeEngine();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      addChatBubble("Tuin", "Jaan, microphone recording is unavailable in this browser context.", true);
      return;
    }
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        audioCtx = new AC();
      }
      if (audioCtx.state === "suspended") await audioCtx.resume();

      const micSource = audioCtx.createMediaStreamSource(micStream);
      micAnalyser = audioCtx.createAnalyser();
      micAnalyser.fftSize = 512;
      micAnalyser.smoothingTimeConstant = 0.65;
      micTimeData = new Uint8Array(micAnalyser.fftSize);
      micFreqData = new Uint8Array(micAnalyser.frequencyBinCount);
      micSource.connect(micAnalyser);

      handsFreeActive = true;
      micPausedByUser = false;
      calibrationSamples = [];
      calibratingUntil = performance.now() + 600;

      btnHandsFree.classList.add("mic-active-ring");
      btnMicPause.innerHTML = SVG_ICONS.pause;
      setTuinStatus("Live Voice");
      micPopup.classList.remove("hidden");
      setDockState("calibrating", "Calibrating room noise...", "Stay silent for half a second so background fan/hum is filtered");
      startUtteranceRecorder();
    } catch (err) {
      stopHandsFreeEngine();
      addChatBubble("Tuin", `Please allow microphone permission so Live Voice can listen (${err.message}).`, true);
    }
  }

  btnHandsFree.addEventListener("click", toggleHandsFree);
  btnMicCancel.addEventListener("click", stopHandsFreeEngine);
  btnMicPause.addEventListener("click", () => {
    if (!handsFreeActive) return;
    micPausedByUser = !micPausedByUser;
    if (micPausedByUser) {
      btnMicPause.innerHTML = SVG_ICONS.play;
      btnMicPause.classList.add("accent");
      if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder._markDiscard?.();
        mediaRecorder.stop();
      }
      setDockState("paused", "Microphone paused", "Click resume to continue speaking");
      setTuinStatus("Mic Paused");
    } else {
      btnMicPause.innerHTML = SVG_ICONS.pause;
      btnMicPause.classList.remove("accent");
      setTuinStatus("Live Voice");
      setDockState("listening", "Listening", "Speak naturally. Background noise is filtered out.");
      startUtteranceRecorder();
    }
  });
  btnMicSendNow.addEventListener("click", () => {
    forceSendActiveVoice();
  });

  // -------------------------------------------------------------------------
  // Modals (Quick Apps + Settings & Warm Paragraph Memory Vault)
  // -------------------------------------------------------------------------
  function closeModal(id) {
    $(id)?.classList.add("hidden");
    if (id === "settingsModal") {
      lockMemorySection("", { notifyBackend: true });
    }
    syncThemeAttributes();
  }
  document.querySelectorAll("[data-close]").forEach((b) => {
    b.addEventListener("click", () => closeModal(b.dataset.close));
  });
  [quickAppsModal, settingsModal].forEach((m) => {
    m.addEventListener("click", (e) => {
      if (e.target === m) closeModal(m.id);
    });
  });

  btnQuickApps.addEventListener("click", () => quickAppsModal.classList.remove("hidden"));
  document.querySelectorAll(".pill-info-icon, .pill[data-tip]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = el.dataset.tip;
      if (!key || !BUTTON_META[key]) return;
      activeTipKey = key;
      activeHoverTarget = el;
      hoverPillName.textContent = BUTTON_META[key].name;
      openInfoPopoverForActive();
    });
  });

  const WEB_QUICK_URLS = {
    nxtwave: "https://learning.ccbp.in/",
    youtube: "https://www.youtube.com",
    linkedin: "https://www.linkedin.com",
    instagram: "https://www.instagram.com",
    github: "https://github.com/simrankumarmalla",
    gmail: "https://mail.google.com",
    speedtest: "https://www.speedtest.net",
  };
  const QUICK_APP_STATUS_LABELS = {
    nxtwave: "Opening NxtWave Learning Portal...",
    youtube: "Opening YouTube...",
    linkedin: "Opening LinkedIn in Chrome...",
    instagram: "Opening Instagram in Chrome...",
    github: "Opening GitHub in Chrome...",
    gmail: "Opening Gmail in Chrome...",
    speedtest: "Opening Speedtest in Chrome...",
    antigravity: "Opening Antigravity IDE...",
    chrome: "Opening Google Chrome...",
    edge: "Opening Microsoft Edge...",
    brave: "Opening Brave Browser...",
    terminal: "Opening Windows Terminal...",
    powershell: "Opening PowerShell...",
    camera: "Opening Camera...",
    explorer: "Opening File Explorer...",
    notepad: "Opening Notepad...",
    paint: "Opening Paint...",
    photos: "Opening Photos...",
    snippingtool: "Opening Snipping Tool...",
    settings: "Opening Windows Settings...",
    store: "Opening Microsoft Store...",
    todo: "Opening Microsoft To Do...",
    weather: "Opening Weather...",
    lenovovantage: "Opening Lenovo Vantage...",
    nahimic: "Opening Nahimic...",
    hillclimbracing: "Launching Hill Climb Racing...",
    calculator: "Opening Calculator...",
    spotify: "Opening Spotify...",
    whatsapp: "Opening WhatsApp...",
    vscode: "Opening VS Code...",
  };

  async function launchQuickApp(app) {
    if (!app) return;
    const normalizedKey = String(app).toLowerCase().trim();
    quickAppsModal.classList.add("hidden");
    console.info("[QuickApps] Triggering:", normalizedKey);
    setTuinStatus(QUICK_APP_STATUS_LABELS[normalizedKey] || `Opening ${normalizedKey}...`);

    try {
      const res = await authFetch("/api/quick-app", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app: normalizedKey }),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        console.error("[QuickApps] Backend launch error:", data);
        const fallbackUrl = data.launchUrl || WEB_QUICK_URLS[normalizedKey];
        if (fallbackUrl) {
          window.open(fallbackUrl, "_blank", "noopener,noreferrer");
        }
        addChatBubble("Tuin", data.message || `Could not open ${normalizedKey}.`, true);
      } else {
        console.info("[QuickApps] Launched cleanly:", data);
        if (data.message) addChatBubble("Tuin", data.message, true);
      }
    } catch (err) {
      console.error("[QuickApps] Network/fetch error:", err);
      const fallbackUrl = WEB_QUICK_URLS[normalizedKey];
      if (fallbackUrl) {
        window.open(fallbackUrl, "_blank", "noopener,noreferrer");
      }
      addChatBubble("Tuin", `Could not reach backend to open ${normalizedKey}: ${err.message}`, true);
    } finally {
      setTuinStatus(handsFreeActive ? (micPausedByUser ? "Mic Paused" : "Listening") : "Online");
    }
  }

  document.querySelectorAll("[data-app]").forEach((btn) => {
    btn.addEventListener("click", () => launchQuickApp(btn.dataset.app));
    btn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        launchQuickApp(btn.dataset.app);
      }
    });
  });

  let memFaceStream = null;
  let memFaceScanCancelled = false;

  function stopMemoryFaceScan() {
    memFaceScanCancelled = true;
    if (memFaceStream) {
      memFaceStream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      memFaceStream = null;
    }
    const vid = $("memFaceVideo");
    if (vid) {
      try { vid.srcObject = null; } catch {}
    }
  }

  function setMemLockError(msg) {
    const errEl = $("memLockError");
    if (!errEl) return;
    if (!msg) {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    } else {
      errEl.textContent = msg;
      errEl.classList.remove("hidden");
    }
  }

  function lockMemorySection(msg = "", { notifyBackend = true } = {}) {
    if (memUnlockTimer) {
      clearTimeout(memUnlockTimer);
      memUnlockTimer = null;
    }
    stopMemoryFaceScan();
    const prevToken = memorySessionToken;
    memorySessionToken = "";
    if (notifyBackend && prevToken && authSessionToken) {
      authFetch("/api/memories/lock", {
        method: "POST",
        headers: { "X-Tuin-Memory-Token": prevToken },
      }).catch(() => {});
    }
    const lockCard = $("memoryLockCard");
    const unlockedWrap = $("memoryUnlockedContent");
    if (lockCard) lockCard.classList.remove("hidden");
    if (unlockedWrap) unlockedWrap.classList.add("hidden");
    if (memShortPara) memShortPara.textContent = "";
    if (memLongPara) memLongPara.textContent = "";
    if (savedNotesList) savedNotesList.innerHTML = "";
    if ($("memLockPassword")) $("memLockPassword").value = "";
    setMemLockError(msg || "");
    const memRingBox = $("memFaceRingBox");
    if (memRingBox) {
      memRingBox.classList.toggle("hidden", !latestAuthStatus.hasFaceId);
    }
    syncThemeAttributes();
  }

  let memUnlockTimer = null;
  function applyUnlockedMemoryToken(memToken, statusObj = null) {
    if (memUnlockTimer) {
      clearTimeout(memUnlockTimer);
      memUnlockTimer = null;
    }
    stopMemoryFaceScan();
    memorySessionToken = memToken;
    if (statusObj) latestAuthStatus = statusObj;
    setMemLockError("");
    const lockCard = $("memoryLockCard");
    const unlockedWrap = $("memoryUnlockedContent");
    const rootEl = document.documentElement;
    if (!lockCard || !unlockedWrap) return;

    rootEl.dataset.unlocking = "true";
    lockCard.classList.add("is-unlocking");
    // Immediately transition CSS state to unlocked mood theme while card dissolves over 850ms
    rootEl.dataset.locked = "false";
    rootEl.dataset.lockState = "unlocked";
    rootEl.dataset.theme = currentMood === "partner" ? "partner" : "study";

    memUnlockTimer = setTimeout(() => {
      memUnlockTimer = null;
      lockCard.classList.add("hidden");
      lockCard.classList.remove("is-unlocking");
      unlockedWrap.classList.remove("hidden");
      delete rootEl.dataset.unlocking;
      syncThemeAttributes();
      refreshMemoriesTab();
    }, 850);
  }

  async function startMemoryFaceScan() {
    const ringBox = $("memFaceRingBox");
    const ringEl = $("memFaceRing");
    const statusEl = $("memFaceStatus");
    const vid = $("memFaceVideo");
    const retryBtn = $("btnMemFaceRetry");
    if (!ringBox || !vid || !latestAuthStatus.hasFaceId || memorySessionToken || !isSessionUnlocked) return;

    stopMemoryFaceScan();
    memFaceScanCancelled = false;
    ringBox.classList.remove("hidden");
    if (retryBtn) retryBtn.classList.add("hidden");
    if (ringEl) {
      ringEl.classList.remove("verified", "warning");
      ringEl.classList.add("scanning");
    }
    if (statusEl) statusEl.textContent = "Looking for Simran...";

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Webcam unavailable");
      }
      memFaceStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: "user" },
        audio: false,
      });
      if (memFaceScanCancelled) {
        stopMemoryFaceScan();
        return;
      }
      vid.srcObject = memFaceStream;
      await vid.play().catch(() => {});

      const faceapi = await ensureFaceApiModelsLoaded();
      if (memFaceScanCancelled) {
        stopMemoryFaceScan();
        return;
      }

      const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.45 });
      const started = Date.now();
      let mismatchCount = 0;

      while (!memFaceScanCancelled && Date.now() - started < 12000 && mismatchCount < 3) {
        const det = await faceapi
          .detectSingleFace(vid, opts)
          .withFaceLandmarks(true)
          .withFaceDescriptor();
        if (memFaceScanCancelled) break;

        if (det && det.descriptor && det.descriptor.length === 128) {
          if (statusEl) statusEl.textContent = "Verifying Simran...";
          const res = await authFetch("/api/memories/unlock", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ descriptor: Array.from(det.descriptor) }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok && data.memoryToken) {
            stopMemoryFaceScan();
            if (ringEl) {
              ringEl.classList.remove("scanning", "warning");
              ringEl.classList.add("verified");
            }
            if (statusEl) statusEl.textContent = "Face Verified";
            setTimeout(() => applyUnlockedMemoryToken(data.memoryToken, data.status), 250);
            return;
          }
          if (res.status === 429 || data.lockedOut) {
            stopMemoryFaceScan();
            if (ringEl) {
              ringEl.classList.remove("scanning");
              ringEl.classList.add("warning");
            }
            if (statusEl) statusEl.textContent = "Low light: use password below";
            setMemLockError(data.error || "Too many failed attempts.");
            if (retryBtn) retryBtn.classList.remove("hidden");
            return;
          }
          mismatchCount += 1;
          await new Promise((r) => setTimeout(r, 900));
        } else {
          await new Promise((r) => setTimeout(r, 350));
        }
      }

      if (!memFaceScanCancelled) {
        stopMemoryFaceScan();
        if (ringEl) {
          ringEl.classList.remove("scanning");
          ringEl.classList.add("warning");
        }
        if (statusEl) statusEl.textContent = "Low light: use password below";
        if (retryBtn) retryBtn.classList.remove("hidden");
      }
    } catch {
      if (!memFaceScanCancelled) {
        stopMemoryFaceScan();
        if (ringEl) {
          ringEl.classList.remove("scanning");
          ringEl.classList.add("warning");
        }
        if (statusEl) statusEl.textContent = "Low light: use password below";
        if (retryBtn) retryBtn.classList.remove("hidden");
      }
    }
  }

  async function submitMemoryPasswordUnlock() {
    setMemLockError("");
    const inp = $("memLockPassword");
    const password = inp ? inp.value : "";
    if (!password) {
      setMemLockError("Please enter your password to unlock memories.");
      return;
    }
    const res = await authFetch("/api/memories/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.memoryToken) {
      setMemLockError(data.error || "Incorrect password.");
      return;
    }
    if (inp) inp.value = "";
    applyUnlockedMemoryToken(data.memoryToken, data.status);
  }

  async function refreshMemoriesTab() {
    if (!memorySessionToken) {
      lockMemorySection("", { notifyBackend: false });
      return;
    }
    if (memShortPara) memShortPara.textContent = "Loading recent moments...";
    if (memLongPara) memLongPara.textContent = "Loading lifetime memories...";
    savedNotesList.textContent = "Loading memories...";
    try {
      const res = await memoryFetch("/api/memories");
      if (!res.ok) {
        lockMemorySection("Memory vault locked. Verify to view memories.", { notifyBackend: false });
        return;
      }
      const data = await res.json();
      memShortPara.textContent = data.shortParagraph || "No recent chats yet. Start chatting with Tuin!";
      memLongPara.textContent = data.longParagraph || "No long-term memories saved yet.";

      savedNotesList.innerHTML = "";
      const notes = Array.isArray(data.notes) ? data.notes : [];
      if (notes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "memory-paragraph";
        empty.textContent = "No memories saved yet. Add a note above for Tuin to remember.";
        savedNotesList.appendChild(empty);
        return;
      }
      notes.forEach((n) => {
        const row = document.createElement("div");
        row.className = "note-row";
        const span = document.createElement("span");
        span.textContent = n.content;
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn mini-btn danger";
        delBtn.innerHTML = SVG_ICONS.trash;
        delBtn.dataset.tip = "forgetMemory";
        delBtn.setAttribute("aria-label", "Forget Note");
        delBtn.addEventListener("click", async () => {
          await memoryFetch(`/api/memories?id=${encodeURIComponent(n.id)}`, { method: "DELETE" });
          refreshMemoriesTab();
        });
        row.appendChild(span);
        row.appendChild(delBtn);
        savedNotesList.appendChild(row);
      });
    } catch {
      savedNotesList.textContent = "Could not load memories right now. Try again shortly.";
    }
  }

  if ($("btnExportMemoriesBackup")) {
    $("btnExportMemoriesBackup").addEventListener("click", async () => {
      const fb = $("memBackupFeedback");
      if (!memorySessionToken) {
        lockMemorySection("Please unlock memories before exporting backup.", { notifyBackend: false });
        return;
      }
      if (fb) fb.textContent = "Exporting backup...";
      try {
        const res = await memoryFetch("/api/memories/backup");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `tuin-memory-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        if (fb) fb.textContent = "Memory backup downloaded cleanly!";
      } catch (err) {
        if (fb) fb.textContent = `Could not export backup: ${err.message}`;
      }
    });
  }

  async function saveNewMemory() {
    if (!memorySessionToken) {
      lockMemorySection("Please unlock memories before adding a note.", { notifyBackend: false });
      return;
    }
    const content = entryNewMem.value.trim();
    if (!content) return;
    entryNewMem.value = "";
    await memoryFetch("/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    refreshMemoriesTab();
  }

  btnSaveMem.addEventListener("click", saveNewMemory);
  entryNewMem.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveNewMemory();
  });

  if ($("btnMemLockUnlock")) {
    $("btnMemLockUnlock").addEventListener("click", submitMemoryPasswordUnlock);
  }
  if ($("memLockPassword")) {
    $("memLockPassword").addEventListener("keydown", (e) => {
      if (e.key === "Enter") submitMemoryPasswordUnlock();
    });
  }
  if ($("btnMemFaceRetry")) {
    $("btnMemFaceRetry").addEventListener("click", () => startMemoryFaceScan());
  }
  if ($("btnLockMemory")) {
    $("btnLockMemory").addEventListener("click", () => {
      lockMemorySection("Memories locked cleanly.");
      if (latestAuthStatus.hasFaceId) startMemoryFaceScan();
    });
  }
  if ($("btnMemLockForgot")) {
    $("btnMemLockForgot").addEventListener("click", () => {
      stopMemoryFaceScan();
      closeModal("settingsModal");
      showLockScreen("recover");
    });
  }

  async function refreshSecurityTab() {
    const secRecoveryStatus = $("secRecoveryStatus");
    const secQuestionInput = $("secQuestionInput");
    const secFaceStatus = $("secFaceStatus");
    const btnSecRemoveFace = $("btnSecRemoveFace");
    const secEmailInp = $("secRecoveryEmailInput");
    const secPhoneInp = $("secRecoveryPhoneInput");
    const secContactFb = $("secContactFeedback");

    if (secRecoveryStatus) {
      secRecoveryStatus.textContent = latestAuthStatus.hasSecurityQuestion
        ? `Security Question active: "${latestAuthStatus.securityQuestion}". Recovery Code is safely hashed (scrypt).`
        : "No Security Question set yet. Recovery Code is safely stored as a one-way scrypt hash.";
    }
    if (secFaceStatus) {
      secFaceStatus.textContent = latestAuthStatus.hasFaceId
        ? `Face ID Active (enrolled ${latestAuthStatus.faceEnrolledAt ? new Date(latestAuthStatus.faceEnrolledAt).toLocaleDateString() : "locally"}). Vectors stored in %LOCALAPPDATA%\\TuinAI\\auth.json.`
        : "Face ID Not Enrolled: unlock uses local on-device biometric vectors only.";
    }
    if (btnSecRemoveFace) {
      btnSecRemoveFace.classList.toggle("hidden", !latestAuthStatus.hasFaceId);
    }
    if (secQuestionInput && latestAuthStatus.securityQuestion && !secQuestionInput.value) {
      secQuestionInput.value = latestAuthStatus.securityQuestion;
    }

    if (isSessionUnlocked && (secEmailInp || secPhoneInp)) {
      try {
        const res = await authFetch("/api/auth/recovery-contacts");
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          if (secEmailInp && !secEmailInp.value) secEmailInp.value = data.email || "";
          if (secPhoneInp && !secPhoneInp.value) secPhoneInp.value = data.phone || "";
          if (secContactFb) {
            const emailMode = data.otpDelivery?.emailConfigured ? "SMTP Ready" : "SMTP Not Configured (Offline Backup Available)";
            const phoneMode = data.otpDelivery?.phoneConfigured ? "SMS Webhook Ready" : "SMS Not Configured";
            secContactFb.textContent = `Contacts saved in auth.json. Email Gateway: ${emailMode} | Phone Gateway: ${phoneMode}.`;
          }
        }
      } catch {}
    }
  }

  function switchSettingsTab(tab) {
    const isMem = tab === "memories";
    const isSys = tab === "system";
    const isSec = tab === "security";
    tabBodyMemories.classList.toggle("hidden", !isMem);
    tabBodySystem.classList.toggle("hidden", !isSys);
    if (tabBodySecurity) tabBodySecurity.classList.toggle("hidden", !isSec);

    tabBtnMemories.classList.toggle("accent", isMem);
    tabBtnSystem.classList.toggle("accent", isSys);
    if (tabBtnSecurity) tabBtnSecurity.classList.toggle("accent", isSec);

    modalTabCaption.textContent = isMem
      ? "Personal Memories"
      : isSec
        ? "Password & Security"
        : "System & Controls";
    if (isMem) {
      if (!memorySessionToken) {
        lockMemorySection("", { notifyBackend: false });
        if (latestAuthStatus.hasFaceId) startMemoryFaceScan();
      } else {
        refreshMemoriesTab();
      }
    } else {
      stopMemoryFaceScan();
      if (isSec) refreshSecurityTab();
      else pollStatus();
    }
    syncThemeAttributes();
  }

  btnSettings.addEventListener("click", () => {
    settingsModal.classList.remove("hidden");
    lockMemorySection("", { notifyBackend: true });
    switchSettingsTab("memories");
  });
  tabBtnMemories.addEventListener("click", () => switchSettingsTab("memories"));
  tabBtnSystem.addEventListener("click", () => switchSettingsTab("system"));
  if (tabBtnSecurity) {
    tabBtnSecurity.addEventListener("click", () => switchSettingsTab("security"));
  }

  // System & Controls Actions
  $("btnSysTestMic").addEventListener("click", async () => {
    sysFeedback.textContent = "Checking browser microphone permission...";
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      sysFeedback.textContent = "Microphone active and ready.";
    } catch (e) {
      sysFeedback.textContent = `Mic notice: ${e.message}`;
    }
  });

  $("btnSysTestVoice").addEventListener("click", async () => {
    sysFeedback.textContent = "Testing Tuin's cloned voice...";
    const res = await authFetch("/api/quick-app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app: "test_voice" }),
    });
    const data = await res.json();
    sysFeedback.textContent = data.message;
    if (data.text) await playVoiceReply(data.text, data.audioBase64 || null);
  });

  $("btnSysFixSpotify").addEventListener("click", async () => {
    const res = await authFetch("/api/quick-app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app: "fix_spotify" }),
    });
    const data = await res.json();
    sysFeedback.textContent = data.message;
  });

  $("btnSysClearChat").addEventListener("click", async () => {
    chatScroll.innerHTML = "";
    lastRenderedDateKey = null;
    const res = await authFetch("/api/quick-app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app: "clear_chat" }),
    });
    const data = await res.json();
    addChatBubble("Tuin", data.message, true);
    sysFeedback.textContent = "On-screen chat cleared.";
  });

  // -------------------------------------------------------------------------
  // Password & Security Settings Handlers
  // -------------------------------------------------------------------------
  function wireEyeToggle(btnId, inputId) {
    const btn = $(btnId);
    const inp = $(inputId);
    if (!btn || !inp) return;
    btn.innerHTML = SVG_ICONS.eye;
    btn.addEventListener("click", () => {
      const showing = inp.type === "text";
      inp.type = showing ? "password" : "text";
      btn.innerHTML = showing ? SVG_ICONS.eye : SVG_ICONS.eyeOff;
    });
  }
  wireEyeToggle("btnLockEye", "lockPasswordInput");
  wireEyeToggle("btnSetupEye", "setupPassInput");
  wireEyeToggle("btnRecoverEye", "recoverNewPassInput");
  wireEyeToggle("btnOtpNewEye", "otpNewPassInput");
  wireEyeToggle("btnSecOldEye", "secOldPass");
  wireEyeToggle("btnSecNewEye", "secNewPass");
  wireEyeToggle("btnEnrollFaceEye", "enrollFacePassword");
  wireEyeToggle("btnMemLockEye", "memLockPassword");

  // -------------------------------------------------------------------------
  // Offline Local Face Recognition Loader & Controls
  // -------------------------------------------------------------------------
  let faceModelsLoadPromise = null;
  function ensureFaceApiModelsLoaded() {
    if (faceModelsLoadPromise) return faceModelsLoadPromise;
    faceModelsLoadPromise = (async () => {
      if (!window.faceapi) {
        throw new Error("Local face-api library failed to load");
      }
      await Promise.all([
        window.faceapi.nets.tinyFaceDetector.loadFromUri("/models"),
        window.faceapi.nets.faceLandmark68TinyNet.loadFromUri("/models"),
        window.faceapi.nets.faceRecognitionNet.loadFromUri("/models"),
      ]);
      return window.faceapi;
    })().catch((err) => {
      faceModelsLoadPromise = null;
      throw err;
    });
    return faceModelsLoadPromise;
  }

  let lockFaceStream = null;
  let lockFaceScanCancelled = false;
  let lockFaceScanRunning = false;

  function stopLockFaceScan() {
    lockFaceScanCancelled = true;
    lockFaceScanRunning = false;
    if (lockFaceStream) {
      lockFaceStream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      lockFaceStream = null;
    }
    const vid = $("lockFaceVideo");
    if (vid) {
      try { vid.srcObject = null; } catch {}
    }
  }

  async function startLockFaceScan() {
    const ringBox = $("lockFaceRingBox");
    const ringEl = $("lockFaceRing");
    const statusEl = $("lockFaceStatus");
    const vid = $("lockFaceVideo");
    const retryBtn = $("btnLockFaceRetry");
    if (!ringBox || !vid || !latestAuthStatus.hasFaceId || isSessionUnlocked) return;

    stopLockFaceScan();
    lockFaceScanCancelled = false;
    lockFaceScanRunning = true;

    ringBox.classList.remove("hidden");
    if (retryBtn) retryBtn.classList.add("hidden");
    if (ringEl) {
      ringEl.classList.remove("verified", "warning");
      ringEl.classList.add("scanning");
    }
    statusEl.textContent = "Looking for Simran...";

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Webcam unavailable");
      }
      lockFaceStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: "user" },
        audio: false,
      });
      if (lockFaceScanCancelled) {
        stopLockFaceScan();
        return;
      }
      vid.srcObject = lockFaceStream;
      await vid.play().catch(() => {});

      const faceapi = await ensureFaceApiModelsLoaded();
      if (lockFaceScanCancelled) {
        stopLockFaceScan();
        return;
      }

      const opts = new faceapi.TinyFaceDetectorOptions({
        inputSize: 224,
        scoreThreshold: 0.45,
      });
      const started = Date.now();
      let mismatchCount = 0;

      while (!lockFaceScanCancelled && Date.now() - started < 12000 && mismatchCount < 3) {
        const det = await faceapi
          .detectSingleFace(vid, opts)
          .withFaceLandmarks(true)
          .withFaceDescriptor();

        if (lockFaceScanCancelled) break;

        if (det && det.descriptor && det.descriptor.length === 128) {
          statusEl.textContent = "Verifying Simran...";
          const res = await fetch("/api/auth/face-login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ descriptor: Array.from(det.descriptor) }),
          });
          const data = await res.json().catch(() => ({}));

          if (res.ok && data.ok && data.token) {
            stopLockFaceScan();
            if (ringEl) {
              ringEl.classList.remove("scanning", "warning");
              ringEl.classList.add("verified");
            }
            statusEl.textContent = "Face Verified";
            authSessionToken = data.token;
            latestAuthStatus = data.status || latestAuthStatus;
            isSessionUnlocked = true;
            setTimeout(() => {
              unlockOverlaySmooth();
            }, 350);
            return;
          }

          if (res.status === 429 || data.lockedOut) {
            stopLockFaceScan();
            if (ringEl) {
              ringEl.classList.remove("scanning");
              ringEl.classList.add("warning");
            }
            statusEl.textContent = "Low light: use password below";
            setLockError(data.error || "Too many failed attempts.");
            if (retryBtn) retryBtn.classList.remove("hidden");
            return;
          }
          mismatchCount += 1;
          await new Promise((r) => setTimeout(r, 900));
        } else {
          await new Promise((r) => setTimeout(r, 350));
        }
      }

      if (!lockFaceScanCancelled) {
        stopLockFaceScan();
        if (ringEl) {
          ringEl.classList.remove("scanning");
          ringEl.classList.add("warning");
        }
        statusEl.textContent = "Low light: use password below";
        if (retryBtn) retryBtn.classList.remove("hidden");
      }
    } catch {
      if (!lockFaceScanCancelled) {
        stopLockFaceScan();
        if (ringEl) {
          ringEl.classList.remove("scanning");
          ringEl.classList.add("warning");
        }
        statusEl.textContent = "Low light: use password below";
        if (retryBtn) retryBtn.classList.remove("hidden");
      }
    }
  }

  if ($("btnLockFaceRetry")) {
    $("btnLockFaceRetry").addEventListener("click", () => startLockFaceScan());
  }

  let enrollFaceStream = null;
  function stopEnrollCamera() {
    if (enrollFaceStream) {
      enrollFaceStream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      enrollFaceStream = null;
    }
    const vid = $("enrollFaceVideo");
    if (vid) {
      try { vid.srcObject = null; } catch {}
    }
  }

  function closeFaceEnrollModal() {
    stopEnrollCamera();
    const modal = $("faceEnrollModal");
    if (modal) modal.classList.add("hidden");
  }

  async function openFaceEnrollModal() {
    const modal = $("faceEnrollModal");
    const vid = $("enrollFaceVideo");
    const statusEl = $("enrollFaceStatus");
    const ringEl = $("enrollFaceRing");
    if (!modal || !vid) return;

    $("enrollFacePassword").value = "";
    if (ringEl) {
      ringEl.classList.remove("verified", "warning");
      ringEl.classList.add("scanning");
    }
    statusEl.textContent = "Confirm your password and look at the camera (captures 3 frames).";
    modal.classList.remove("hidden");

    try {
      enrollFaceStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 480 }, height: { ideal: 360 }, facingMode: "user" },
        audio: false,
      });
      vid.srcObject = enrollFaceStream;
      await vid.play().catch(() => {});
    } catch (err) {
      statusEl.textContent = `Camera access issue: ${err.message}`;
      if (ringEl) {
        ringEl.classList.remove("scanning");
        ringEl.classList.add("warning");
      }
    }
  }

  if ($("btnSecEnrollFace")) {
    $("btnSecEnrollFace").addEventListener("click", () => openFaceEnrollModal());
  }
  if ($("btnCloseFaceEnrollModal")) {
    $("btnCloseFaceEnrollModal").addEventListener("click", closeFaceEnrollModal);
  }
  if ($("btnCancelFaceEnroll")) {
    $("btnCancelFaceEnroll").addEventListener("click", closeFaceEnrollModal);
  }

  if ($("btnStartFaceEnroll")) {
    $("btnStartFaceEnroll").addEventListener("click", async () => {
      const vid = $("enrollFaceVideo");
      const statusEl = $("enrollFaceStatus");
      const ringEl = $("enrollFaceRing");
      const currentPassword = $("enrollFacePassword").value;
      if (!currentPassword) {
        statusEl.textContent = "Please enter your Current Password below first.";
        return;
      }
      if (!enrollFaceStream) {
        statusEl.textContent = "Camera stream not ready. Please check camera permission.";
        return;
      }
      try {
        statusEl.textContent = "Loading local Face ID models...";
        const faceapi = await ensureFaceApiModelsLoaded();
        const opts = new faceapi.TinyFaceDetectorOptions({
          inputSize: 224,
          scoreThreshold: 0.45,
        });

        const frames = [];
        const startTime = Date.now();
        while (frames.length < 3 && Date.now() - startTime < 12000) {
          const det = await faceapi
            .detectSingleFace(vid, opts)
            .withFaceLandmarks(true)
            .withFaceDescriptor();
          if (det && det.descriptor && det.descriptor.length === 128) {
            frames.push(Array.from(det.descriptor));
            statusEl.textContent = `Captured frame ${frames.length}/3, hold still...`;
            await new Promise((r) => setTimeout(r, 250));
          } else {
            statusEl.textContent = "Center your face in the pink ring...";
            await new Promise((r) => setTimeout(r, 300));
          }
        }
        if (frames.length < 3) {
          statusEl.textContent = "Could not capture 3 clear face frames. Try brighter lighting.";
          return;
        }

        const averaged = new Array(128).fill(0);
        for (const f of frames) {
          for (let i = 0; i < 128; i++) averaged[i] += f[i];
        }
        for (let i = 0; i < 128; i++) averaged[i] /= frames.length;

        const res = await authFetch("/api/auth/face-enroll", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ currentPassword, descriptor: averaged }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          statusEl.textContent = data.error || "Could not save Face ID.";
          return;
        }

        stopEnrollCamera();
        latestAuthStatus = data.status || latestAuthStatus;
        if (ringEl) {
          ringEl.classList.remove("scanning", "warning");
          ringEl.classList.add("verified");
        }
        statusEl.textContent = "Face ID Enrolled & Saved Locally";
        secFeedback.textContent = "Face ID enrolled locally into %LOCALAPPDATA%\\TuinAI\\auth.json!";
        refreshSecurityTab();
        setTimeout(() => closeFaceEnrollModal(), 800);
      } catch (err) {
        statusEl.textContent = `Face enrollment error: ${err.message}`;
      }
    });
  }

  if ($("btnSecRemoveFace")) {
    $("btnSecRemoveFace").addEventListener("click", async () => {
      const res = await authFetch("/api/auth/face-enroll", { method: "DELETE" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        secFeedback.textContent = data.error || "Could not remove Face ID.";
        return;
      }
      latestAuthStatus = data.status || latestAuthStatus;
      secFeedback.textContent = "Face ID disabled and deleted from auth.json.";
      refreshSecurityTab();
    });
  }

  const secFeedback = $("secFeedback");
  const secNewRecoveryDisplay = $("secNewRecoveryDisplay");

  if ($("btnSecChangePass")) {
    $("btnSecChangePass").addEventListener("click", async () => {
      const oldPassword = $("secOldPass").value;
      const newPassword = $("secNewPass").value;
      const confirmPassword = $("secConfirmPass").value;
      if (!oldPassword || !newPassword) {
        secFeedback.textContent = "Please enter your current and new password.";
        return;
      }
      if (newPassword !== confirmPassword) {
        secFeedback.textContent = "New password and confirmation do not match.";
        return;
      }
      const res = await authFetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        secFeedback.textContent = data.error || "Could not update password.";
        return;
      }
      latestAuthStatus = data.status || latestAuthStatus;
      $("secOldPass").value = "";
      $("secNewPass").value = "";
      $("secConfirmPass").value = "";
      secFeedback.textContent = "Password updated securely with salted scrypt hash!";
    });
  }

  if ($("btnSecRegenRecovery")) {
    $("btnSecRegenRecovery").addEventListener("click", async () => {
      const currentPassword = $("secCurrentForRecovery").value;
      if (!currentPassword) {
        secFeedback.textContent = "Enter your Current Password below to regenerate Recovery Code.";
        return;
      }
      const res = await authFetch("/api/auth/regenerate-recovery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        secFeedback.textContent = data.error || "Could not regenerate Recovery Code.";
        return;
      }
      latestAuthStatus = data.status || latestAuthStatus;
      $("secCurrentForRecovery").value = "";
      secNewRecoveryDisplay.textContent = `NEW RECOVERY CODE: ${data.recoveryCode}`;
      secNewRecoveryDisplay.classList.remove("hidden");
      secFeedback.textContent = "New 8-character Recovery Code generated! Save it somewhere safe.";
      refreshSecurityTab();
    });
  }

  if ($("btnSecSaveContacts")) {
    $("btnSecSaveContacts").addEventListener("click", async () => {
      const email = $("secRecoveryEmailInput")?.value.trim() || "";
      const phone = $("secRecoveryPhoneInput")?.value.trim() || "";
      const currentPassword = $("secRecoveryContactPass")?.value || "";
      const fb = $("secContactFeedback");
      if (!currentPassword) {
        if (fb) fb.textContent = "Enter your Current Password below to save recovery contacts.";
        return;
      }
      const res = await authFetch("/api/auth/recovery-contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, email, phone }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (fb) fb.textContent = data.error || "Could not update recovery contacts.";
        return;
      }
      latestAuthStatus = data.status || latestAuthStatus;
      if ($("secRecoveryContactPass")) $("secRecoveryContactPass").value = "";
      if (fb) {
        fb.textContent = `Recovery contacts updated cleanly (Email: ${data.contacts?.maskedEmail || "Not set"}, Phone: ${data.contacts?.maskedPhone || "Not set"}).`;
      }
      if (secFeedback) secFeedback.textContent = "Recovery Email & Phone updated securely in auth.json!";
    });
  }

  if ($("btnSecSaveQA")) {
    $("btnSecSaveQA").addEventListener("click", async () => {
      const currentPassword = $("secCurrentForRecovery").value;
      const securityQuestion = $("secQuestionInput").value.trim();
      const securityAnswer = $("secAnswerInput").value;
      if (!currentPassword) {
        secFeedback.textContent = "Enter your Current Password first to update Security Question.";
        return;
      }
      const res = await authFetch("/api/auth/security-question", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, securityQuestion, securityAnswer }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        secFeedback.textContent = data.error || "Could not save Security Question.";
        return;
      }
      latestAuthStatus = data.status || latestAuthStatus;
      $("secCurrentForRecovery").value = "";
      $("secAnswerInput").value = "";
      secFeedback.textContent = "Security Question updated and hashed securely!";
      refreshSecurityTab();
    });
  }

  async function performLockAndLogout() {
    lockMemorySection("", { notifyBackend: false });
    try {
      await authFetch("/api/auth/logout", { method: "POST" });
    } catch {}
    authSessionToken = "";
    memorySessionToken = "";
    isSessionUnlocked = false;
    closeModal("settingsModal");
    closeModal("quickAppsModal");
    showLockScreen("unlock", "Tuin locked cleanly. Enter password to continue.");
  }

  if ($("btnSecLockNow")) {
    $("btnSecLockNow").addEventListener("click", performLockAndLogout);
  }
  if ($("btnHeaderLock")) {
    $("btnHeaderLock").addEventListener("click", performLockAndLogout);
  }

  // -------------------------------------------------------------------------
  // Lock Screen Overlay (Unlock, First-Time Setup, 6-Digit OTP & Backup Recovery)
  // -------------------------------------------------------------------------
  const tuinLockOverlay = $("tuinLockOverlay");
  const lockSubtitle = $("lockSubtitle");
  const lockErrorMsg = $("lockErrorMsg");
  const lockUnlockView = $("lockUnlockView");
  const lockSetupView = $("lockSetupView");
  const lockRecoveryCreatedView = $("lockRecoveryCreatedView");
  const lockRecoverView = $("lockRecoverView");

  function syncThemeAttributes() {
    const rootEl = document.documentElement;
    const mood = currentMood === "partner" ? "partner" : "study";
    const mainLocked = Boolean(
      tuinLockOverlay &&
        !tuinLockOverlay.classList.contains("hidden") &&
        !tuinLockOverlay.classList.contains("is-unlocking")
    );
    const lockCard = $("memoryLockCard");
    const memLocked = Boolean(
      settingsModal &&
        !settingsModal.classList.contains("hidden") &&
        tabBodyMemories &&
        !tabBodyMemories.classList.contains("hidden") &&
        lockCard &&
        !lockCard.classList.contains("hidden") &&
        !lockCard.classList.contains("is-unlocking")
    );
    const anyLocked = mainLocked || memLocked;
    rootEl.dataset.mood = mood;
    rootEl.dataset.locked = anyLocked ? "true" : "false";
    rootEl.dataset.lockState = mainLocked ? "locked" : memLocked ? "memory-locked" : "unlocked";
    rootEl.dataset.theme = anyLocked ? "crimson" : mood;
    if (thinkingBar) {
      thinkingBar.dataset.indicator = mood === "partner" ? "heart" : "book";
    }
  }
  syncThemeAttributes();

  let lockTransitionTimer = null;
  function unlockOverlaySmooth() {
    if (lockTransitionTimer) {
      clearTimeout(lockTransitionTimer);
      lockTransitionTimer = null;
    }
    const rootEl = document.documentElement;
    rootEl.dataset.unlocking = "true";
    tuinLockOverlay.classList.remove("is-locking-enter");
    tuinLockOverlay.classList.add("is-unlocking");
    syncThemeAttributes();
    startUnlockedSession();

    lockTransitionTimer = setTimeout(() => {
      lockTransitionTimer = null;
      tuinLockOverlay.classList.add("hidden");
      tuinLockOverlay.classList.remove("is-unlocking");
      delete rootEl.dataset.unlocking;
      syncThemeAttributes();
    }, 850);
  }

  let selectedOtpChannel = "email";
  let otpExpiryInterval = null;
  let otpCooldownInterval = null;

  function stopOtpTimers() {
    if (otpExpiryInterval) {
      clearInterval(otpExpiryInterval);
      otpExpiryInterval = null;
    }
    if (otpCooldownInterval) {
      clearInterval(otpCooldownInterval);
      otpCooldownInterval = null;
    }
  }

  function getOtpDigitBoxes() {
    return Array.from(document.querySelectorAll("#otpDigitGroup .otp-digit-box"));
  }

  function clearOtpDigitBoxes() {
    getOtpDigitBoxes().forEach((box) => {
      box.value = "";
    });
  }

  function getOtpCodeFromBoxes() {
    return getOtpDigitBoxes()
      .map((box) => (box.value || "").replace(/\D/g, ""))
      .join("");
  }

  function setOtpChannel(channel) {
    selectedOtpChannel = channel === "phone" ? "phone" : "email";
    const emailBtn = $("btnOtpChannelEmail");
    const phoneBtn = $("btnOtpChannelPhone");
    if (emailBtn) emailBtn.classList.toggle("active", selectedOtpChannel === "email");
    if (phoneBtn) phoneBtn.classList.toggle("active", selectedOtpChannel === "phone");
  }

  function setRecoverySubMode(subMode = "otp") {
    const isOtp = subMode === "otp";
    const isReg = subMode === "register";
    const isBackup = subMode === "backup";
    const otpSub = $("otpRecoverySubView");
    const backupSub = $("backupRecoverySubView");
    const regSub = $("registerContactsSubView");
    if (otpSub) otpSub.classList.toggle("hidden", !isOtp);
    if (backupSub) backupSub.classList.toggle("hidden", !isBackup);
    if (regSub) regSub.classList.toggle("hidden", !isReg);
    if (isOtp) {
      lockSubtitle.textContent = "Receive a 6-digit verification code on your registered Email or Phone.";
    } else if (isReg) {
      lockSubtitle.textContent = "Confirm your current password to register your Email ID & Phone Number.";
      $("regContactCurrentPass")?.focus();
    } else {
      lockSubtitle.textContent = "Reset your Tuin password using your 8-character Backup Code or Security Question.";
      $("recoverCodeInput")?.focus();
    }
  }

  function startOtpCountdowns(expiresInSec = 300, cooldownSec = 60) {
    stopOtpTimers();
    let expiryLeft = Math.max(1, Number(expiresInSec) || 300);
    let cooldownLeft = Math.max(1, Number(cooldownSec) || 60);

    const expiryEl = $("otpExpiryTimer");
    const resendBtn = $("btnResendOtpCode");

    const renderExpiry = () => {
      if (!expiryEl) return;
      const m = String(Math.floor(expiryLeft / 60)).padStart(2, "0");
      const s = String(expiryLeft % 60).padStart(2, "0");
      expiryEl.textContent = expiryLeft > 0 ? `${m}:${s}` : "Expired";
    };
    const renderCooldown = () => {
      if (!resendBtn) return;
      if (cooldownLeft > 0) {
        resendBtn.disabled = true;
        resendBtn.textContent = `Resend Code (${cooldownLeft}s)`;
      } else {
        resendBtn.disabled = false;
        resendBtn.textContent = "Resend Code";
      }
    };

    renderExpiry();
    renderCooldown();

    otpExpiryInterval = setInterval(() => {
      expiryLeft = Math.max(0, expiryLeft - 1);
      renderExpiry();
      if (expiryLeft === 0) {
        clearInterval(otpExpiryInterval);
        otpExpiryInterval = null;
      }
    }, 1000);

    otpCooldownInterval = setInterval(() => {
      cooldownLeft = Math.max(0, cooldownLeft - 1);
      renderCooldown();
      if (cooldownLeft === 0) {
        clearInterval(otpCooldownInterval);
        otpCooldownInterval = null;
      }
    }, 1000);
  }

  getOtpDigitBoxes().forEach((box, idx, all) => {
    box.addEventListener("input", () => {
      const digits = box.value.replace(/\D/g, "");
      if (digits.length > 1) {
        digits
          .slice(0, all.length - idx)
          .split("")
          .forEach((d, offset) => {
            all[idx + offset].value = d;
          });
        const nextIdx = Math.min(all.length - 1, idx + digits.length);
        all[nextIdx].focus();
        return;
      }
      box.value = digits;
      if (digits && idx < all.length - 1) {
        all[idx + 1].focus();
      }
    });
    box.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !box.value && idx > 0) {
        all[idx - 1].value = "";
        all[idx - 1].focus();
      } else if (e.key === "Enter") {
        submitOtpReset();
      }
    });
    box.addEventListener("paste", (e) => {
      const pasted = (e.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, 6);
      if (!pasted) return;
      e.preventDefault();
      pasted.split("").forEach((d, i) => {
        if (all[i]) all[i].value = d;
      });
      const focusIdx = Math.min(all.length - 1, pasted.length - 1);
      if (all[focusIdx]) all[focusIdx].focus();
    });
  });

  function setLockError(msg) {
    if (!msg) {
      lockErrorMsg.textContent = "";
      lockErrorMsg.classList.add("hidden");
    } else {
      lockErrorMsg.textContent = msg;
      lockErrorMsg.classList.remove("hidden");
    }
  }

  function showLockScreen(mode = "unlock", infoMsg = "") {
    stopLockFaceScan();
    if (mode !== "recover") stopOtpTimers();
    if (lockTransitionTimer) {
      clearTimeout(lockTransitionTimer);
      lockTransitionTimer = null;
    }
    const wasHidden = tuinLockOverlay.classList.contains("hidden");
    tuinLockOverlay.classList.remove("hidden", "is-unlocking");
    if (wasHidden) {
      tuinLockOverlay.classList.add("is-locking-enter");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          tuinLockOverlay.classList.remove("is-locking-enter");
        });
      });
    }
    setLockError(infoMsg || "");
    lockUnlockView.classList.toggle("hidden", mode !== "unlock");
    lockSetupView.classList.toggle("hidden", mode !== "setup");
    lockRecoveryCreatedView.classList.toggle("hidden", mode !== "recovery_created");
    lockRecoverView.classList.toggle("hidden", mode !== "recover");

    const ringBox = $("lockFaceRingBox");
    if (ringBox) {
      ringBox.classList.toggle("hidden", !(mode === "unlock" && latestAuthStatus.hasFaceId));
    }

    if (mode === "setup") {
      lockSubtitle.textContent = "Create your private Tuin password (min 8 chars, spaces & Unicode supported).";
      $("setupPassInput")?.focus();
    } else if (mode === "recover") {
      const emailHint = $("otpEmailHint");
      const phoneHint = $("otpPhoneHint");
      if (emailHint) emailHint.textContent = latestAuthStatus.maskedRecoveryEmail || "Not configured";
      if (phoneHint) phoneHint.textContent = latestAuthStatus.maskedRecoveryPhone || "Not configured";
      const defaultChannel = !latestAuthStatus.hasRecoveryEmail && latestAuthStatus.hasRecoveryPhone ? "phone" : "email";
      setOtpChannel(defaultChannel);

      if ($("otpStep2Group")) $("otpStep2Group").classList.add("hidden");
      if ($("otpDispatchNotice")) {
        $("otpDispatchNotice").textContent = "";
        $("otpDispatchNotice").classList.add("hidden");
      }
      clearOtpDigitBoxes();

      const hasSQ = Boolean(latestAuthStatus.hasSecurityQuestion && latestAuthStatus.securityQuestion);
      $("recoverSecQGroup").classList.toggle("hidden", !hasSQ);
      if (hasSQ) {
        $("recoverSecQuestionLabel").textContent = `Security Question: ${latestAuthStatus.securityQuestion}`;
      }
      setRecoverySubMode("otp");
    } else if (mode === "recovery_created") {
      lockSubtitle.textContent = "Password saved! Keep this one-time Recovery Code safe before continuing.";
    } else {
      lockSubtitle.textContent = latestAuthStatus.hasFaceId
        ? "Scan your face or enter your password to unlock Tuin's AI sanctuary."
        : "Enter your password to unlock Tuin's AI sanctuary.";
      $("lockPasswordInput")?.focus();
      if (latestAuthStatus.hasFaceId && !latestAuthStatus.lockedOut) {
        startLockFaceScan();
      }
    }
    syncThemeAttributes();
  }

  async function requestOtpCode() {
    setLockError("");
    const sendBtn = $("btnSendOtpCode");
    const notice = $("otpDispatchNotice");
    if (sendBtn) {
      sendBtn.disabled = true;
      sendBtn.textContent = "Sending 6-Digit Code...";
    }
    try {
      const res = await fetch("/api/auth/forgot/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel: selectedOtpChannel }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setLockError(data.error || "Could not send 6-digit verification code.");
        if (notice && (data.fallbackAvailable || data.gatewayNotConfigured || data.missingContact)) {
          notice.textContent = "Tip: Click 'Use Offline Backup Recovery Code' below to recover anytime offline.";
          notice.classList.remove("hidden");
        }
        return;
      }

      if (notice) {
        notice.textContent = `6-digit code sent to ${data.maskedTarget}. Check your ${data.channel === "phone" ? "SMS messages" : "inbox"}.`;
        notice.classList.remove("hidden");
      }
      if ($("otpStep2Group")) $("otpStep2Group").classList.remove("hidden");
      clearOtpDigitBoxes();
      startOtpCountdowns(data.expiresIn || 300, data.cooldownSeconds || 60);
      getOtpDigitBoxes()[0]?.focus();
    } finally {
      if (sendBtn) {
        sendBtn.disabled = false;
        sendBtn.textContent = "Send 6-Digit Code";
      }
    }
  }

  async function submitOtpReset() {
    setLockError("");
    const code = getOtpCodeFromBoxes();
    const newPassword = $("otpNewPassInput")?.value || "";
    const confirmPassword = $("otpConfirmPassInput")?.value || "";
    if (code.length !== 6) {
      setLockError("Please enter all 6 digits of your verification code.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setLockError("New passwords do not match.");
      return;
    }
    const res = await fetch("/api/auth/forgot/verify-reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, newPassword, confirmPassword }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      setLockError(data.error || "Verification failed.");
      return;
    }
    stopOtpTimers();
    clearOtpDigitBoxes();
    if ($("otpNewPassInput")) $("otpNewPassInput").value = "";
    if ($("otpConfirmPassInput")) $("otpConfirmPassInput").value = "";
    authSessionToken = data.token;
    latestAuthStatus = data.status || latestAuthStatus;
    isSessionUnlocked = true;
    $("lockCreatedRecoveryCode").textContent = `NEW RECOVERY CODE: ${data.recoveryCode}`;
    showLockScreen("recovery_created");
  }

  async function submitUnlock() {
    stopLockFaceScan();
    setLockError("");
    const password = $("lockPasswordInput").value;
    if (!password) {
      setLockError("Please enter your password.");
      return;
    }
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setLockError(data.error || "Incorrect password.");
      return;
    }
    $("lockPasswordInput").value = "";
    authSessionToken = data.token;
    latestAuthStatus = data.status || latestAuthStatus;
    isSessionUnlocked = true;
    unlockOverlaySmooth();
  }

  async function submitFirstSetup() {
    setLockError("");
    const password = $("setupPassInput").value;
    const confirm = $("setupConfirmInput").value;
    if (password !== confirm) {
      setLockError("Passwords do not match.");
      return;
    }
    const res = await fetch("/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        password,
        recoveryEmail: $("setupEmailInput")?.value.trim() || "",
        recoveryPhone: $("setupPhoneInput")?.value.trim() || "",
        securityQuestion: $("setupSecQInput").value.trim(),
        securityAnswer: $("setupSecAInput").value,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setLockError(data.error || "Could not save password.");
      return;
    }
    authSessionToken = data.token;
    latestAuthStatus = data.status || latestAuthStatus;
    isSessionUnlocked = true;
    $("setupPassInput").value = "";
    $("setupConfirmInput").value = "";
    if ($("setupEmailInput")) $("setupEmailInput").value = "";
    if ($("setupPhoneInput")) $("setupPhoneInput").value = "";
    $("setupSecAInput").value = "";
    $("lockCreatedRecoveryCode").textContent = `RECOVERY CODE: ${data.recoveryCode}`;
    showLockScreen("recovery_created");
  }

  async function submitRecoveryReset() {
    setLockError("");
    const recoveryCode = $("recoverCodeInput").value.trim();
    const securityAnswer = $("recoverSecAnsInput").value;
    const newPassword = $("recoverNewPassInput").value;
    const confirm = $("recoverConfirmPassInput").value;
    if (!recoveryCode && !securityAnswer) {
      setLockError("Enter your 8-character Recovery Code or Security Answer.");
      return;
    }
    if (newPassword !== confirm) {
      setLockError("New passwords do not match.");
      return;
    }
    const res = await fetch("/api/auth/recover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recoveryCode, securityAnswer, newPassword }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setLockError(data.error || "Recovery verification failed.");
      return;
    }
    authSessionToken = data.token;
    latestAuthStatus = data.status || latestAuthStatus;
    isSessionUnlocked = true;
    $("recoverCodeInput").value = "";
    $("recoverSecAnsInput").value = "";
    $("recoverNewPassInput").value = "";
    $("recoverConfirmPassInput").value = "";
    $("lockCreatedRecoveryCode").textContent = `NEW RECOVERY CODE: ${data.recoveryCode}`;
    showLockScreen("recovery_created");
  }

  $("btnLockUnlock").addEventListener("click", submitUnlock);
  $("lockPasswordInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitUnlock();
  });
  $("btnLockForgot").addEventListener("click", () => showLockScreen("recover"));
  $("btnLockBack").addEventListener("click", () => showLockScreen("unlock"));
  $("btnLockSetup").addEventListener("click", submitFirstSetup);
  $("btnLockRecover").addEventListener("click", submitRecoveryReset);
  if ($("btnOtpChannelEmail")) {
    $("btnOtpChannelEmail").addEventListener("click", () => setOtpChannel("email"));
  }
  if ($("btnOtpChannelPhone")) {
    $("btnOtpChannelPhone").addEventListener("click", () => setOtpChannel("phone"));
  }
  if ($("btnSendOtpCode")) {
    $("btnSendOtpCode").addEventListener("click", requestOtpCode);
  }
  if ($("btnResendOtpCode")) {
    $("btnResendOtpCode").addEventListener("click", requestOtpCode);
  }
  if ($("btnVerifyOtpReset")) {
    $("btnVerifyOtpReset").addEventListener("click", submitOtpReset);
  }
  async function submitLockSaveContacts() {
    setLockError("");
    const currentPassword = $("regContactCurrentPass")?.value || "";
    const email = $("regContactEmail")?.value.trim() || "";
    const phone = $("regContactPhone")?.value.trim() || "";
    if (!currentPassword) {
      setLockError("Enter your Current Password to register recovery contacts.");
      return;
    }
    if (!email && !phone) {
      setLockError("Enter at least a Recovery Email ID or Phone Number.");
      return;
    }
    const loginRes = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: currentPassword }),
    });
    const loginData = await loginRes.json().catch(() => ({}));
    if (!loginRes.ok || !loginData.ok || !loginData.token) {
      setLockError(loginData.error || "Incorrect current password.");
      return;
    }
    authSessionToken = loginData.token;
    const saveRes = await authFetch("/api/auth/recovery-contacts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currentPassword,
        email: email || undefined,
        phone: phone || undefined,
      }),
    });
    const saveData = await saveRes.json().catch(() => ({}));
    await authFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    authSessionToken = "";
    if (!saveRes.ok || !saveData.ok) {
      setLockError(saveData.error || "Could not save recovery Email & Phone.");
      return;
    }
    latestAuthStatus = saveData.status || latestAuthStatus;
    if ($("regContactCurrentPass")) $("regContactCurrentPass").value = "";
    if ($("otpEmailHint")) $("otpEmailHint").textContent = latestAuthStatus.maskedRecoveryEmail || "Not configured";
    if ($("otpPhoneHint")) $("otpPhoneHint").textContent = latestAuthStatus.maskedRecoveryPhone || "Not configured";
    setOtpChannel(phone ? "phone" : "email");
    setRecoverySubMode("otp");
    if ($("otpDispatchNotice")) {
      $("otpDispatchNotice").textContent = `Saved! Email: ${latestAuthStatus.maskedRecoveryEmail || "Not set"} | Phone: ${latestAuthStatus.maskedRecoveryPhone || "Not set"}.`;
      $("otpDispatchNotice").classList.remove("hidden");
    }
  }

  if ($("btnSwitchToRegisterContacts")) {
    $("btnSwitchToRegisterContacts").addEventListener("click", () => {
      setLockError("");
      setRecoverySubMode("register");
    });
  }
  if ($("btnBackToOtpFromRegister")) {
    $("btnBackToOtpFromRegister").addEventListener("click", () => {
      setLockError("");
      setRecoverySubMode("otp");
    });
  }
  if ($("btnLockSaveContacts")) {
    $("btnLockSaveContacts").addEventListener("click", submitLockSaveContacts);
  }
  if ($("btnSwitchToBackupRecover")) {
    $("btnSwitchToBackupRecover").addEventListener("click", () => {
      setLockError("");
      setRecoverySubMode("backup");
    });
  }
  if ($("btnSwitchToOtpRecover")) {
    $("btnSwitchToOtpRecover").addEventListener("click", () => {
      setLockError("");
      setRecoverySubMode("otp");
    });
  }
  $("btnEnterAfterRecovery").addEventListener("click", () => {
    unlockOverlaySmooth();
  });

  // -------------------------------------------------------------------------
  // Global Keyboard Shortcuts (Ctrl+M, Ctrl+U, Esc)
  // -------------------------------------------------------------------------
  document.addEventListener("keydown", (e) => {
    if (!isSessionUnlocked) return;
    if ((e.ctrlKey && e.key.toLowerCase() === "r") || e.key === "F5") {
      e.preventDefault();
      triggerAppRefresh();
    } else if (e.ctrlKey && e.key.toLowerCase() === "m") {
      e.preventDefault();
      toggleHandsFree();
    } else if (e.ctrlKey && e.key.toLowerCase() === "u") {
      e.preventDefault();
      ensureAudioUnlocked();
      filePicker.value = "";
      filePicker.click();
    } else if (e.key === "Escape") {
      closeTooltips();
      closeFaceEnrollModal();
      closeModal("quickAppsModal");
      closeModal("settingsModal");
      stopSpeaking();
    }
  });

  // -------------------------------------------------------------------------
  // Background Status, Live Ping Polling (1.5s) & Top-Left App Refresh
  // -------------------------------------------------------------------------
  const AUTO_REFRESH_MS = 1500;
  let isPollingStatus = false;
  let isManualRefreshing = false;

  async function pollStatus({ force = false } = {}) {
    if (!isSessionUnlocked) return;
    if (!force && isPollingStatus) return;
    isPollingStatus = true;
    try {
      const t0 = performance.now();
      const res = await authFetch("/api/status");
      const rtt = Math.round(performance.now() - t0);
      const data = await res.json();

      const ping = data.pingMs !== null && data.pingMs !== undefined ? data.pingMs : rtt;
      pillPing.textContent = ping === null ? "Offline" : `${ping} ms`;
      pillPing.classList.remove("ping-good", "ping-mid", "ping-bad");
      if (ping === null || ping >= 280) pillPing.classList.add("ping-bad");
      else if (ping >= 120) pillPing.classList.add("ping-mid");
      else pillPing.classList.add("ping-good");

      pillCloud.textContent = data.cloudConnected ? "Synced" : "Local";
      pillBattery.textContent = data.battery?.text || "AC";

      sysStatsCard.textContent =
        `Battery: ${data.battery?.detail || "AC Power"}   |   Ping: ${ping} ms\n` +
        `Cloud Sync: ${data.cloudConnected ? "Connected" : "Local"}   |   Voice Engine: ${data.voiceEngine}\n` +
        `AI Engine: ${data.model}`;

      sysLogsBox.textContent =
        data.toolLogs && data.toolLogs.length > 0
          ? data.toolLogs.join("\n")
          : "No Windows app or web actions triggered yet in this session.";

      if (Array.isArray(data.timerAlerts)) {
        for (const al of data.timerAlerts) {
          const msg = `Sunona jaan, your ${al.minutes}-minute focus session on ${al.topic} is complete! Drink some water for me, meri jaan.`;
          addChatBubble("Tuin", msg, true);
          playVoiceReply(msg);
        }
      }
    } catch {
      pillPing.textContent = "Offline";
      pillPing.classList.remove("ping-good", "ping-mid");
      pillPing.classList.add("ping-bad");
    } finally {
      isPollingStatus = false;
    }
  }

  async function triggerAppRefresh() {
    const refreshBtn = $("btnRefresh");
    if (!isSessionUnlocked || isManualRefreshing) return;
    isManualRefreshing = true;
    if (refreshBtn) {
      refreshBtn.classList.add("is-refreshing");
      refreshBtn.setAttribute("aria-busy", "true");
    }
    const prevLabel = avatarStateLabel?.textContent || "Online";
    setTuinStatus("Refreshing...");
    const started = Date.now();
    try {
      const tasks = [
        pollStatus({ force: true }),
        authFetch("/api/auth/status")
          .then((r) => r.json())
          .then((st) => {
            if (st && st.configured !== undefined) latestAuthStatus = st;
          })
          .catch(() => {}),
      ];
      if (settingsModal && !settingsModal.classList.contains("hidden")) {
        if (tabBodyMemories && !tabBodyMemories.classList.contains("hidden") && memorySessionToken) {
          tasks.push(refreshMemoriesTab());
        } else if (tabBodySecurity && !tabBodySecurity.classList.contains("hidden")) {
          tasks.push(refreshSecurityTab());
        }
      }
      await Promise.allSettled(tasks);
      const elapsed = Date.now() - started;
      if (elapsed < 450) {
        await new Promise((r) => setTimeout(r, 450 - elapsed));
      }
    } finally {
      isManualRefreshing = false;
      if (refreshBtn) {
        refreshBtn.classList.remove("is-refreshing");
        refreshBtn.removeAttribute("aria-busy");
      }
      setTuinStatus(
        prevLabel === "Refreshing..."
          ? (handsFreeActive ? (micPausedByUser ? "Mic Paused" : "Listening") : "Online")
          : prevLabel
      );
    }
  }

  if ($("btnRefresh")) {
    $("btnRefresh").addEventListener("click", triggerAppRefresh);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && isSessionUnlocked) {
      pollStatus();
    }
  });

  // Initial Load (Lock Gate First -> Unlocked Session Second)
  async function startUnlockedSession() {
    if (!isSessionUnlocked) return;
    if (!hasInitialGreeting) {
      hasInitialGreeting = true;
      try {
        const res = await authFetch("/api/history");
        const data = await res.json();
        (data.items || []).forEach((c) => {
          addChatBubble(c.role === "user" ? "Tuin's Sweetheart Simran" : "Tuin", c.content, c.role !== "user", c.time, c.createdAt || null);
        });
      } catch {}

      const greeting = "Sunona Simran, meri jaan! I am right here with you. How are you feeling right now?";
      addChatBubble("Tuin", greeting, true);
      playVoiceReply(greeting);
    }

    pollStatus();
    if (!pollTimerStarted) {
      pollTimerStarted = true;
      setInterval(() => {
        if (!document.hidden && isSessionUnlocked) {
          pollStatus();
        }
      }, AUTO_REFRESH_MS);
    }
  }

  async function init() {
    try {
      const res = await fetch("/api/auth/status");
      const data = await res.json();
      latestAuthStatus = data || latestAuthStatus;
      if (!data.configured) {
        showLockScreen("setup");
      } else {
        showLockScreen(
          "unlock",
          data.lockedOut ? `Too many attempts. Locked for ${data.retryAfterSeconds}s.` : ""
        );
      }
    } catch {
      showLockScreen("unlock", "Connecting to local Tuin security gate...");
    }
  }

  init();
})();
