# ❤️ Tuin — Romantic AI Life-Partner & Study Companion

**Tuin** is an offline-first, voice-enabled Windows 11 desktop AI assistant, caring romantic life partner, and personal study companion built with **Node.js + Vanilla HTML/CSS/JS + Three.js + offline `@vladmandic/face-api`**.

---

## 🌟 Architecture & Active Files

- **Terminal CLI & Launcher (`backend/cli.js`, `run_tuin.bat`)**: Offline Face ID / scrypt password lock gate, `change pass` & `forgot password` recovery, `face setup`, Terminal chat modes (`1`–`3`), and Pink Visual TUI launcher (`4`).
- **Desktop HTTP Server & Security Gate (`backend/server.js`, `backend/auth.js`, `backend/env.js`)**: Localhost-only server with `Host`/`Origin` validation, `X-Tuin-Token` sessions, CSP headers, sliding-window rate limiting, and encrypted/hashed credential storage in `%LOCALAPPDATA%\TuinAI\auth.json`.
- **AI Brain & Safety Controls (`backend/brain.js`)**: Multi-model Gemini integration with spend caps (`TUIN_DAILY_REQUEST_CAP`, `TUIN_MAX_OUTPUT_TOKENS`), `<untrusted_attachment>` upload isolation, and tool-stripping during document/image inspection.
- **Supabase Cloud Memory & Backups (`backend/memory.js`, `supabase_rls.sql`)**: Paragraph-formatted short/long-term memories, timeline lookup, JSON backup export, and Row Level Security SQL policies.
- **Allowlisted Quick Apps & Tools (`backend/tools.js`)**: Launches 30 allowlisted Chrome web apps, browsers, developer tools, Windows 11 utilities, and Lenovo LOQ apps safely with `shell: false`.
- **Voice & Cloned TTS (`backend/voice.js`)**: Sarvam AI cloned voice synthesis using credentials from `%LOCALAPPDATA%\TuinAI\.env`, with free Windows Speech and browser `speechSynthesis` fallbacks.
- **Pink TUI Frontend (`frontend/`)**: 3D Three.js heart particles (`particles.js`), 60 FPS avatar lip-sync (`avatar.js`, `lipsync.js`), offline Face ID (`face-scan.html`, `js/face-scan.js`), and interactive UI (`index.html`, `js/app.js`, `css/style.css`).

---

## 🚀 Quick Start

1. Store your secrets safely outside OneDrive in `%LOCALAPPDATA%\TuinAI\.env` (see `.env.example` for template keys).
2. Run [supabase_rls.sql](supabase_rls.sql) in your Supabase SQL Editor if syncing cloud memories.
3. Launch Tuin:
   ```powershell
   node backend/cli.js
   ```
   Or double-click `run_tuin.bat`.
