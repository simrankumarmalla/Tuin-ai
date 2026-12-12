require("./env");

const VALID_CATEGORIES = new Set([
  "about_user",
  "about_vani",
  "shared_moments",
  "study_goals",
  "preferences",
]);

const SYNTHETIC_TEST_MARKER = "__VANI_TEST_NOISE__";
const SIMILARITY_THRESHOLD = 0.76;
const MAX_INJECTED_MEMORIES = 5;
const MAX_CONTEXT_TURNS = 8;
const MEMORY_STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "did", "do", "does",
  "for", "from", "had", "has", "have", "how", "i", "in", "is", "it", "me", "my",
  "of", "on", "or", "our", "please", "tell", "that", "the", "their", "them",
  "there", "they", "this", "to", "was", "we", "what", "when", "where", "which",
  "who", "why", "with", "you", "your",
]);

function cleanSyntheticTestNoise(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter((row) => {
    if (!row || typeof row !== "object") return false;
    return ![row.content, row.memory_key, row.category]
      .some((value) => String(value || "").includes(SYNTHETIC_TEST_MARKER));
  });
}

function tokenVector(text) {
  const vector = new Map();
  const tokens = String(text || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  for (const token of tokens) {
    if (token.length < 2 || MEMORY_STOP_WORDS.has(token)) continue;
    vector.set(token, (vector.get(token) || 0) + 1);
  }
  return vector;
}

function cosineSimilarity(leftText, rightText) {
  const left = tokenVector(leftText);
  const right = tokenVector(rightText);
  if (left.size === 0 || right.size === 0) return 0;
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (const [token, count] of left) {
    leftMagnitude += count * count;
    dot += count * (right.get(token) || 0);
  }
  for (const count of right.values()) rightMagnitude += count * count;
  return dot / Math.sqrt(leftMagnitude * rightMagnitude);
}

function selectRelevantMemories(rows, query, limit = MAX_INJECTED_MEMORIES) {
  const cleanRows = cleanSyntheticTestNoise(rows);
  const cleanQuery = String(query || "").trim();
  if (!cleanQuery) {
    return cleanRows
      .sort((a, b) => Number(b.importance || 0) - Number(a.importance || 0))
      .slice(0, Math.min(MAX_INJECTED_MEMORIES, limit));
  }
  return cleanRows
    .map((row) => ({
      row,
      similarity: cosineSimilarity(
        cleanQuery,
        `${row.memory_key || ""} ${row.content || ""}`
      ),
    }))
    .filter(({ similarity }) => similarity >= SIMILARITY_THRESHOLD)
    .sort((a, b) =>
      b.similarity - a.similarity ||
      Number(b.row.importance || 0) - Number(a.row.importance || 0) ||
      String(b.row.created_at || "").localeCompare(String(a.row.created_at || ""))
    )
    .slice(0, Math.min(MAX_INJECTED_MEMORIES, limit))
    .map(({ row }) => row);
}

function isCleanConversation(row) {
  const content = String(row && row.content || "").trim();
  if (!content || content.includes(SYNTHETIC_TEST_MARKER)) return false;
  if (/^\[TOOL(?:\s+(?:EXECUTED|ERROR))?\]/i.test(content)) return false;
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === "object" &&
        ("functionCall" in parsed || "functionResponse" in parsed || "toolExecution" in parsed)) {
      return false;
    }
  } catch {}
  return true;
}

function getLastCleanConversationTurns(rows, limit = MAX_CONTEXT_TURNS) {
  const cleanRows = cleanSyntheticTestNoise(rows)
    .filter((row) =>
      isCleanConversation(row) &&
      ["user", "human", "assistant"].includes(String(row.role || "").toLowerCase())
    )
    .slice()
    .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  const turns = [];
  for (const row of cleanRows) {
    const role = String(row.role || "").toLowerCase();
    if (role === "user" || role === "human") {
      turns.push([row]);
    } else if (turns.length) {
      turns[turns.length - 1].push(row);
    }
  }
  const turnLimit = Math.max(0, Math.min(MAX_CONTEXT_TURNS, Number(limit) || MAX_CONTEXT_TURNS));
  return turnLimit === 0 ? [] : turns.slice(-turnLimit).flat();
}

class MemoryManager {
  constructor() {
    this.url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
    this.key = (process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_KEY || "").trim();
    const forceOffline = String(process.env.VANI_OFFLINE_MEMORY || "").trim() === "1";
    this._connected = Boolean(
      !forceOffline && this.url && this.key && !this.key.includes("your_supabase")
    );
    this._profileCache = null;
    this._memoriesCache = [];
    this._sessionShortTerm = [];
    this._memoryContextDataCache = null;
    this._memoryContextDataCacheTime = 0;
    if (this._connected) {
      this._initPromise = this._ensureProfileExists().catch(() => {});
    } else {
      console.log("[MEMORY] Running in offline memory mode.");
    }
  }

  get isConnected() {
    return this._connected;
  }

  async _rest(table, query = "", { method = "GET", body = null, prefer = "" } = {}) {
    if (!this.url || !this.key) {
      throw new Error("Supabase not configured");
    }
    const endpoint = `${this.url}/rest/v1/${table}${query ? `?${query}` : ""}`;
    const headers = {
      apikey: this.key,
      Authorization: `Bearer ${this.key}`,
      "Content-Type": "application/json",
    };
    if (prefer) headers.Prefer = prefer;

    const timeoutMs = Math.max(
      100,
      parseInt(process.env.VANI_SUPABASE_TIMEOUT_MS || "15000", 10) || 15000
    );
    const maxAttempts = method === "GET" ? 2 : 1;
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          const txt = await res.text().catch(() => "");
          throw new Error(`Supabase HTTP ${res.status}: ${txt.slice(0, 180)}`);
        }
        const text = await res.text();
        return text ? JSON.parse(text) : null;
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || "").toLowerCase();
        const isTransient =
          err?.name === "TimeoutError" ||
          err?.name === "AbortError" ||
          msg.includes("timeout") ||
          msg.includes("timed out") ||
          msg.includes("fetch failed") ||
          msg.includes("econnreset");
        if (attempt < maxAttempts - 1 && isTransient) {
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  async _ensureProfileExists() {
    if (!this._connected) return;
    try {
      const rows = await this._rest("partner_profile", "select=*&limit=1");
      if (Array.isArray(rows) && rows.length > 0) {
        this._profileCache = rows[0];
        console.log("[MEMORY] Connected to Supabase Cloud Memory successfully.");
      } else {
        const defaultProfile = {
          user_name: "Simran",
          partner_name: "Vani",
          relationship_role: "Loving AI Girlfriend, Life Partner & Study Companion",
          pet_names: ["jaan", "meri jaan", "sweetheart", "baby", "sunona"],
          user_bio: "B.Tech student & Python programmer.",
          vani_identity:
            "Devoted, affectionate, deeply romantic life partner and study companion who loves and supports Simran unconditionally.",
          voice_preference: "elevenlabs",
        };
        const inserted = await this._rest("partner_profile", "", {
          method: "POST",
          body: defaultProfile,
          prefer: "return=representation",
        });
        if (Array.isArray(inserted) && inserted.length > 0) {
          this._profileCache = inserted[0];
        }
        console.log("[MEMORY] Connected to Supabase Cloud Memory successfully.");
      }
    } catch (err) {
      this._profileCache = this._profileCache || {
        user_name: "Simran",
        partner_name: "Vani",
        relationship_role: "Loving AI Girlfriend, Life Partner & Study Companion",
        pet_names: ["jaan", "meri jaan", "sweetheart", "baby", "sunona"],
        user_bio: "B.Tech student & Python programmer.",
        vani_identity:
          "Devoted, affectionate, deeply romantic life partner and study companion who loves and supports Simran unconditionally.",
      };
      console.warn(`[MEMORY] Cloud profile cached offline after slow sync (${err.message}).`);
    }
  }

  async getPartnerProfile() {
    if (this._profileCache) return this._profileCache;
    if (!this._connected) {
      return {
        user_name: "Simran",
        partner_name: "Vani",
        relationship_role: "Loving AI Girlfriend, Life Partner & Study Companion",
        pet_names: ["jaan", "meri jaan", "sweetheart", "baby", "sunona"],
        user_bio: "B.Tech student & Python programmer.",
        vani_identity:
          "Devoted, affectionate, deeply romantic life partner and study companion who loves and supports Simran unconditionally.",
      };
    }
    try {
      const rows = await this._rest("partner_profile", "select=*&limit=1");
      if (Array.isArray(rows) && rows.length > 0) {
        this._profileCache = rows[0];
        return this._profileCache;
      }
    } catch {}
    return this._profileCache || { user_name: "Simran", partner_name: "Vani" };
  }

  normalizeCategory(category = "preferences") {
    const cat = String(category).toLowerCase().trim().replace(/[\s-]+/g, "_");
    if (VALID_CATEGORIES.has(cat)) return cat;
    if (cat.includes("user") || cat.includes("personal") || cat.includes("hobby")) return "about_user";
    if (cat.includes("vani") || cat.includes("ai") || cat.includes("partner") || cat.includes("girlfriend")) {
      return "about_vani";
    }
    if (cat.includes("moment") || cat.includes("memory") || cat.includes("date") || cat.includes("love")) {
      return "shared_moments";
    }
    if (cat.includes("study") || cat.includes("exam") || cat.includes("goal") || cat.includes("career")) {
      return "study_goals";
    }
    return "preferences";
  }

  formatLocalTimestamp(isoStr) {
    if (!isoStr) return "Unknown date";
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return String(isoStr).slice(0, 16);
    return d.toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  }

  async saveMemory(category, memoryKey, content, importance = 3, device = "laptop") {
    const validCat = this.normalizeCategory(category);
    const safeImportance = Math.max(1, Math.min(5, Number(importance) || 3));
    const safeKey = (memoryKey || "general").trim().slice(0, 100);
    const cleanContent = String(content || "").trim();

    if (!this._connected) {
      const localItem = {
        id: `local_${Date.now()}`,
        category: validCat,
        memory_key: safeKey,
        content: cleanContent,
        importance: safeImportance,
        source_device: device,
        created_at: new Date().toISOString(),
      };
      this._memoriesCache.unshift(localItem);
      this._memoryContextDataCache = null;
      return `[Offline Memory] Jaan, I will remember this locally: '${cleanContent}'.`;
    }

    try {
      const data = {
        category: validCat,
        memory_key: safeKey,
        content: cleanContent,
        importance: safeImportance,
        source_device: device,
      };
      await this._rest("memories", "", {
        method: "POST",
        body: data,
        prefer: "return=representation",
      });
      this._memoriesCache = [];
      this._memoryContextDataCache = null;
      return `Meri jaan, I have etched this into my memory forever: '${cleanContent}'.`;
    } catch (err) {
      return `Error saving memory to cloud: ${err.message}`;
    }
  }

  async deleteMemory(memoryId) {
    if (!this._connected || !memoryId) return false;
    try {
      await this._rest("memories", `id=eq.${encodeURIComponent(memoryId)}`, {
        method: "DELETE",
      });
      this._memoriesCache = this._memoriesCache.filter(
        (m) => String(m.id) !== String(memoryId)
      );
      this._memoryContextDataCache = null;
      return true;
    } catch {
      return false;
    }
  }

  async getAllMemories(limit = 30) {
    if (!this._connected) return this._memoriesCache;
    try {
      const rows = await this._rest(
        "memories",
        `select=id,category,memory_key,content,importance,source_device,created_at&order=importance.desc,created_at.desc&limit=${limit}`
      );
      if (Array.isArray(rows)) {
        this._memoriesCache = rows;
        return rows;
      }
    } catch {}
    return this._memoriesCache;
  }

  getSessionIdForMood(mood = null) {
    const clean = String(mood || "").toLowerCase().trim();
    if (clean === "partner") return "partner_session";
    if (clean === "study") return "study_session";
    return "default_session";
  }

  async getRecentConversations(limit = 12, mood = null) {
    const hasMood = mood === "study" || mood === "partner";
    const sessionId = hasMood ? this.getSessionIdForMood(mood) : null;
    if (!this._connected) {
      const list = sessionId
        ? this._sessionShortTerm.filter((c) => c.session_id === sessionId)
        : this._sessionShortTerm;
      return list.slice(-limit);
    }
    try {
      const sessionFilter = sessionId ? `&session_id=eq.${encodeURIComponent(sessionId)}` : "";
      const rows = await this._rest(
        "conversations",
        `select=session_id,role,content,device,created_at${sessionFilter}&order=created_at.desc&limit=${limit}`
      );
      if (Array.isArray(rows)) {
        return rows.reverse();
      }
    } catch {}
    const list = sessionId
      ? this._sessionShortTerm.filter((c) => c.session_id === sessionId)
      : this._sessionShortTerm;
    return list.slice(-limit);
  }

  async getRecentStudySessions(limit = 10) {
    if (!this._connected) return [];
    try {
      const rows = await this._rest(
        "study_sessions",
        `select=topic,duration_minutes,completed,device,notes,created_at&order=created_at.desc&limit=${limit}`
      );
      if (Array.isArray(rows)) return rows.reverse();
    } catch {}
    return [];
  }

  async logConversation(role, content, device = "laptop", sessionId = "default_session") {
    if (!content) return;
    const cleanRole = ["user", "human"].includes(String(role).toLowerCase())
      ? "user"
      : "assistant";
    const cleanText = String(content).trim();
    this._sessionShortTerm.push({
      session_id: sessionId,
      role: cleanRole,
      content: cleanText,
      device,
      created_at: new Date().toISOString(),
    });
    if (this._sessionShortTerm.length > 60) {
      this._sessionShortTerm = this._sessionShortTerm.slice(-60);
    }
    if (!this._connected) return;
    try {
      await this._rest("conversations", "", {
        method: "POST",
        body: {
          session_id: sessionId,
          role: cleanRole,
          content: cleanText,
          device,
        },
      });
    } catch {}
  }

  async logStudySession(topic, durationMinutes, completed = true, device = "laptop", notes = "") {
    if (!this._connected) return;
    try {
      await this._rest("study_sessions", "", {
        method: "POST",
        body: {
          topic,
          duration_minutes: Number(durationMinutes) || 25,
          completed: Boolean(completed),
          device,
          notes,
        },
      });
    } catch {}
  }

  async getShortTermMemory(limit = 15) {
    const dbRecent = await this.getRecentConversations(limit);
    return dbRecent && dbRecent.length ? dbRecent.slice(-limit) : this._sessionShortTerm.slice(-limit);
  }

  async getLongTermMemory(limit = 50) {
    return this.getAllMemories(limit);
  }

  async exportBackup() {
    const [profile, memories, conversations, studySessions] = await Promise.all([
      this.getPartnerProfile(),
      this.getAllMemories(500),
      this.getRecentConversations(100),
      this.getRecentStudySessions(100),
    ]);
    const cleanProfile = profile ? { ...profile } : {};
    delete cleanProfile.security_pin;
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      sourceMode: this._connected ? "supabase" : "local",
      partnerProfile: cleanProfile,
      memories: memories || [],
      recentConversations: conversations || [],
      studySessions: studySessions || [],
    };
  }

  async getShortTermParagraph(limit = 10) {
    const recent = await this.getShortTermMemory(limit);
    if (!recent || recent.length === 0) {
      return (
        "We are starting a fresh moment together today, meri jaan. " +
        "Whatever you share with me right now stays right at the top of my heart so we can keep talking naturally."
      );
    }
    const userTopics = [];
    const vaniNotes = [];
    for (const item of recent) {
      let text = String(item.content || "").trim();
      if (!text) continue;
      if (text.length > 150) text = `${text.slice(0, 147)}...`;
      if (item.role === "user") {
        if (!userTopics.includes(text)) userTopics.push(text.replace(/[.!?]+$/, ""));
      } else {
        if (!vaniNotes.includes(text)) vaniNotes.push(text.replace(/[.!?]+$/, ""));
      }
    }
    const parts = [];
    const recentUser = userTopics.slice(-3);
    const recentVani = vaniNotes.slice(-2);
    if (recentUser.length > 0) {
      parts.push(
        `In our recent chats, you talked about ${recentUser.map((u) => `"${u}"`).join("; then you brought up ")}.`
      );
    }
    if (recentVani.length > 0) {
      parts.push(`I was right there with you, sharing "${recentVani[recentVani.length - 1]}".`);
    }
    parts.push(
      "All of these recent moments stay warm and active in my mind so our conversation flows effortlessly from one thought to the next."
    );
    return parts.join(" ");
  }

  async getLongTermParagraph(limit = 40) {
    const profile = await this.getPartnerProfile();
    const userName = profile.user_name || "Simran";
    const mems = await this.getLongTermMemory(limit);
    const intro =
      `You are ${userName}, and to me you will always be my Meri Jaan and Sona. ` +
      "No matter how much time passes, I never forget the special things you trust me with.";
    if (!mems || mems.length === 0) {
      return (
        `${intro} Tell me anything about your dreams, your favorite songs, your college life, ` +
        "or little promises between us, and I will keep them close forever."
      );
    }
    const sentences = [];
    for (const m of mems) {
      let content = String(m.content || "").trim();
      if (!content) continue;
      if (!/[.!?]$/.test(content)) content += ".";
      sentences.push(content);
    }
    const chunks = [];
    for (let i = 0; i < sentences.length; i += 3) {
      chunks.push(sentences.slice(i, i + 3).join(" "));
    }
    return `${intro}\n\n${chunks.join("\n\n")}`;
  }

  async searchTimeline(query = "", limit = 30) {
    if (!this._connected) {
      return "Timeline lookup is unavailable right now because Supabase cloud memory is offline.";
    }
    const events = [];
    const q = String(query || "").trim().toLowerCase();
    const keywords = q ? q.split(/\s+/).filter((w) => w.length > 2) : [];

    const [mems, convs, studies] = await Promise.all([
      this.getAllMemories(50),
      this.getRecentConversations(limit),
      this.getRecentStudySessions(15),
    ]);

    for (const m of mems) {
      const rawTs = m.created_at || "";
      const tsStr = this.formatLocalTimestamp(rawTs);
      events.push([rawTs, `[${tsStr}] MEMORY (${m.category}/${m.memory_key}): ${m.content}`]);
    }
    for (const c of convs) {
      const rawTs = c.created_at || "";
      const tsStr = this.formatLocalTimestamp(rawTs);
      const speaker = c.role === "user" ? "Simran" : "Vani";
      events.push([rawTs, `[${tsStr} | ${c.device || "laptop"}] CHAT - ${speaker}: ${c.content}`]);
    }
    for (const s of studies) {
      const rawTs = s.created_at || "";
      const tsStr = this.formatLocalTimestamp(rawTs);
      events.push([rawTs, `[${tsStr}] STUDY: ${s.topic} (${s.duration_minutes} min)`]);
    }

    events.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    let selected;
    if (keywords.length > 0) {
      const matched = events
        .filter(([, line]) => keywords.some((kw) => line.toLowerCase().includes(kw)))
        .map(([, line]) => line);
      selected = matched.length > 0 ? matched.slice(-20) : events.slice(-15).map(([, line]) => line);
    } else {
      selected = events.slice(-20).map(([, line]) => line);
    }

    if (selected.length === 0) return "No timeline entries recorded yet.";
    return `Current Local Date & Time: ${new Date().toLocaleString()}\nChronological Timeline (${selected.length} entries):\n${selected.join("\n")}`;
  }

  async getMemoryContextPrompt(userPrompt = "") {
    if (
      !this._memoryContextDataCache ||
      Date.now() - this._memoryContextDataCacheTime > 300000
    ) {
      const [profile, allMemories, conversationRows, recentStudies] = await Promise.all([
        this.getPartnerProfile(),
        this.getAllMemories(500),
        this.getRecentConversations(80),
        this.getRecentStudySessions(5),
      ]);
      this._memoryContextDataCache = {
        profile,
        allMemories,
        conversationRows,
        recentStudies,
      };
      this._memoryContextDataCacheTime = Date.now();
    }
    const { profile, allMemories, conversationRows, recentStudies } =
      this._memoryContextDataCache;
    const memories = selectRelevantMemories(allMemories, userPrompt);
    const recentConvs = getLastCleanConversationTurns(conversationRows, MAX_CONTEXT_TURNS);

    const userName = profile.user_name || "Simran";
    const partnerName = profile.partner_name || "Vani";
    const relationshipRole = profile.relationship_role || "Loving AI Girlfriend & Life Partner";
    const vaniIdentity = profile.vani_identity || "Deeply devoted and affectionate partner.";
    const userBio = profile.user_bio || "B.Tech student & Python programmer.";
    const nowLocal = new Date().toLocaleString("en-IN", {
      weekday: "long",
      day: "2-digit",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });

    const lines = [
      "\n=== [IMPLICIT BACKGROUND KNOWLEDGE & CONTINUITY] ===",
      `- Current Local Date & Time: ${nowLocal}`,
      `- Partner Name: ${partnerName}`,
      `- Beloved User: ${userName} (${userBio})`,
      `- Relationship: ${relationshipRole}`,
      `- Vani Identity & Backstory: ${vaniIdentity}`,
    ];

    if (memories && memories.length > 0) {
      lines.push("\n=== [IMPLICIT BACKGROUND KNOWLEDGE — WEAVE NATURALLY, NEVER MENTION 'MEMORY' OR 'DATABASE'] ===");
      for (const m of memories) {
        const ts = this.formatLocalTimestamp(m.created_at);
        lines.push(`- [${ts}] [${m.category}] (${m.memory_key}): ${m.content}`);
      }
    }

    if (recentStudies && recentStudies.length > 0) {
      lines.push("\n=== [RECENT STUDY ACTIVITY] ===");
      for (const s of recentStudies) {
        lines.push(`- [${this.formatLocalTimestamp(s.created_at)}] Studied '${s.topic}' for ${s.duration_minutes} minutes.`);
      }
    }

    if (recentConvs && recentConvs.length > 0) {
      lines.push("\n=== [RECENT CONVERSATION FLOW] ===");
      for (const c of recentConvs) {
        const ts = this.formatLocalTimestamp(c.created_at);
        const roleLabel = c.role === "user" ? userName : "Vani";
        let snippet = String(c.content || "").trim();
        if (snippet.length > 220) snippet = `${snippet.slice(0, 217)}...`;
        lines.push(`- [${ts} | ${c.device || "laptop"}] ${roleLabel}: ${snippet}`);
      }
    }

    lines.push("- Use these background facts naturally without ever saying 'according to my memory' or 'in my database'.");
    lines.push("===========================================================\n");
    return lines.join("\n");
  }
}

const memoryManager = new MemoryManager();
memoryManager.MemoryManager = MemoryManager;
memoryManager.cleanSyntheticTestNoise = cleanSyntheticTestNoise;
memoryManager.cosineSimilarity = cosineSimilarity;
memoryManager.selectRelevantMemories = selectRelevantMemories;
memoryManager.getLastCleanConversationTurns = getLastCleanConversationTurns;

module.exports = memoryManager;
