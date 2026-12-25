/* AyuYukti (आयुयुक्ति) — In-Browser MedGemma 2 E4B Engine (LiteRT-LM WebGPU)
 *
 * Lazy-loads @litert-lm/core only when the user chooses to initialize MedGemma.
 * Supports:
 *   1. Local .litertlm file / Blob (100% offline, no token required)
 *   2. Hugging Face Hub hf:// URI using the user's own access token (never hardcoded)
 *
 * Reference: https://developers.google.com/edge/litert-lm/models/medgemma-2
 */
(function () {
  "use strict";

  const DEFAULT_SDK_URL = "https://cdn.jsdelivr.net/npm/@litert-lm/core@0.21.0/+esm";
  const DEFAULT_HF_REPO = "hf://litert-community/medgemma-2-e4b-it-litert-lm";
  const HF_TERMS_URL = "https://huggingface.co/litert-community/medgemma-2-e4b-it-litert-lm";
  const SESSION_TOKEN_KEY = "ayuyukti_hf_token_session";

  const SYSTEM_PROMPT = [
    "You are AyuYukti (आयुयुक्ति), a clinical decision-support assistant powered by MedGemma 2 E4B running on-device.",
    "Synthesize evidence across ALL provided modalities together: kiosk vitals, blood report markers (with reference ranges and flags), 12-lead ECG measurements/trace, radiology written reports and attached images, allergies, medical history, and longitudinal visit trends.",
    "Safety rules:",
    "- This is for preliminary clinician review and educational demo purposes only, NOT a definitive diagnosis or prescription.",
    "- Never prescribe specific medication dosages. Always flag documented patient allergies before mentioning treatments.",
    "- Explicitly highlight acute red flags (e.g., severe hypertension, hypoxia SpO2 < 95%, ischemic ECG changes, elevated troponin, hyperkalemia, worsening renal function) first.",
    "- Clearly note when information is absent or uncertain; do not invent lab values or imaging findings that were not provided.",
  ].join("\n");

  const listeners = new Set();

  const internal = {
    sdk: null,
    engine: null,
    activeConversation: null,
    status: "idle", // idle | checking | loading | ready | error
    statusMessage: "Simulated mode active (no WebGPU model loaded)",
    error: null,
    sourceType: null, // "local" | "hf"
    sourceLabel: "",
    maxNumTokens: 8192,
    enableThinking: false,
    includeImages: false,
    sdkUrl: DEFAULT_SDK_URL,
    hfRepo: DEFAULT_HF_REPO,
    lastBenchmark: null,
    webgpu: { checked: false, supported: false, adapterName: "", reason: "" },
  };

  function getSnapshot() {
    return {
      status: internal.status,
      statusMessage: internal.statusMessage,
      error: internal.error,
      sourceType: internal.sourceType,
      sourceLabel: internal.sourceLabel,
      maxNumTokens: internal.maxNumTokens,
      enableThinking: internal.enableThinking,
      includeImages: internal.includeImages,
      sdkUrl: internal.sdkUrl,
      hfRepo: internal.hfRepo,
      lastBenchmark: internal.lastBenchmark,
      webgpu: { ...internal.webgpu },
      isReady: internal.status === "ready" && Boolean(internal.engine),
      isGenerating: Boolean(internal.activeConversation),
    };
  }

  function emit() {
    const snap = getSnapshot();
    listeners.forEach((fn) => {
      try { fn(snap); } catch { /* ignore subscriber errors */ }
    });
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function setStatus(status, statusMessage, error = null) {
    internal.status = status;
    internal.statusMessage = statusMessage;
    internal.error = error;
    emit();
  }

  function getSessionToken() {
    try { return sessionStorage.getItem(SESSION_TOKEN_KEY) || ""; } catch { return ""; }
  }

  function saveSessionToken(token, remember) {
    try {
      if (remember && token) sessionStorage.setItem(SESSION_TOKEN_KEY, token);
      else sessionStorage.removeItem(SESSION_TOKEN_KEY);
    } catch { /* ignore */ }
  }

  function redactSecrets(text) {
    return String(text ?? "").replace(/hf_[A-Za-z0-9_]{8,}/g, "hf_[REDACTED]");
  }

  function isValidModelUri(uri) {
    return /^(?:hf:\/\/|https?:\/\/)/i.test(String(uri || "").trim());
  }

  function updatePreferences(prefs = {}) {
    if (prefs.maxNumTokens === 4096 || prefs.maxNumTokens === 8192) {
      internal.maxNumTokens = prefs.maxNumTokens;
    }
    if (typeof prefs.enableThinking === "boolean") {
      internal.enableThinking = prefs.enableThinking;
    }
    if (typeof prefs.includeImages === "boolean") {
      internal.includeImages = prefs.includeImages;
    }
    if (typeof prefs.sdkUrl === "string" && prefs.sdkUrl.trim()) {
      internal.sdkUrl = prefs.sdkUrl.trim();
    }
    if (typeof prefs.hfRepo === "string" && isValidModelUri(prefs.hfRepo)) {
      internal.hfRepo = prefs.hfRepo.trim();
    }
    emit();
  }

  async function checkWebGPU() {
    if (!("gpu" in navigator) || !navigator.gpu) {
      internal.webgpu = {
        checked: true,
        supported: false,
        adapterName: "",
        reason: "WebGPU is not available in this browser. Use a recent Chrome, Edge, or desktop browser with hardware acceleration enabled.",
      };
      emit();
      return internal.webgpu;
    }
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) {
        internal.webgpu = {
          checked: true,
          supported: false,
          adapterName: "",
          reason: "No compatible WebGPU graphics adapter was detected on this device.",
        };
      } else {
        let adapterName = "WebGPU GPU Adapter";
        if (adapter.info) {
          const parts = [adapter.info.vendor, adapter.info.architecture, adapter.info.device, adapter.info.description]
            .filter(Boolean);
          if (parts.length) adapterName = parts.join(" · ");
        } else if (typeof adapter.requestAdapterInfo === "function") {
          try {
            const info = await adapter.requestAdapterInfo();
            const parts = [info?.vendor, info?.architecture, info?.description].filter(Boolean);
            if (parts.length) adapterName = parts.join(" · ");
          } catch { /* ignore */ }
        }
        internal.webgpu = {
          checked: true,
          supported: true,
          adapterName,
          reason: "",
        };
      }
    } catch (err) {
      internal.webgpu = {
        checked: true,
        supported: false,
        adapterName: "",
        reason: `WebGPU initialization error: ${err?.message || String(err)}`,
      };
    }
    emit();
    return internal.webgpu;
  }

  async function loadSdk(sdkUrl) {
    const url = (sdkUrl || internal.sdkUrl || DEFAULT_SDK_URL).trim();
    if (internal.sdk && internal.sdkUrl === url) return internal.sdk;
    const mod = await import(/* @vite-ignore */ url);
    if (!mod || !mod.Engine) {
      throw new Error(`Loaded module at ${url} does not export Engine from @litert-lm/core.`);
    }
    internal.sdk = mod;
    internal.sdkUrl = url;
    return mod;
  }

  async function unloadModel() {
    cancelGeneration();
    if (internal.engine) {
      try { await internal.engine.delete(); } catch { /* ignore */ }
      internal.engine = null;
    }
    internal.sourceType = null;
    internal.sourceLabel = "";
    internal.lastBenchmark = null;
    setStatus("idle", "Model unloaded — using simulated demo mode.", null);
  }

  function cancelGeneration() {
    if (internal.activeConversation) {
      try { internal.activeConversation.cancel?.(); } catch { /* ignore */ }
      internal.activeConversation = null;
      emit();
    }
  }

  async function loadModel({
    sourceType,
    file = null,
    accessToken = "",
    rememberToken = false,
    hfRepo = "",
    sdkUrl = "",
    maxNumTokens,
    enableThinking,
    includeImages,
    onProgress = null,
  }) {
    updatePreferences({ maxNumTokens, enableThinking, includeImages, sdkUrl, hfRepo });

    const progress = (msg) => {
      internal.statusMessage = msg;
      emit();
      if (typeof onProgress === "function") onProgress(msg);
    };

    if (sourceType === "local" && !file) {
      throw new Error("Please select a .litertlm model file first.");
    }
    if (sourceType === "hf") {
      const candidateRepo = String(hfRepo || internal.hfRepo || DEFAULT_HF_REPO).trim();
      if (/^hf_[A-Za-z0-9_]+$/i.test(candidateRepo)) {
        throw new Error(
          `It looks like you pasted a Hugging Face access token into the Repository field. Put ${DEFAULT_HF_REPO} in "Hugging Face Repository" and paste your hf_... token into "Your Hugging Face Access Token".`
        );
      }
      if (!isValidModelUri(candidateRepo)) {
        throw new Error(
          `Invalid Hugging Face repository URI. Use ${DEFAULT_HF_REPO} (must start with hf:// or https://).`
        );
      }
      const token = String(accessToken || "").trim();
      if (!token) {
        throw new Error("Please enter your Hugging Face access token (with HAI-DEF terms accepted) or choose a local .litertlm file.");
      }
      internal.hfRepo = candidateRepo;
      saveSessionToken(token, rememberToken);
    }

    await unloadModel();
    setStatus("checking", "Checking WebGPU availability…");

    const gpu = await checkWebGPU();
    if (!gpu.supported) {
      const msg = gpu.reason || "WebGPU is required to run MedGemma 2 E4B in the browser.";
      setStatus("error", msg, msg);
      throw new Error(msg);
    }

    try {
      setStatus("loading", "Loading @litert-lm/core WebGPU runtime…");
      progress("Loading @litert-lm/core runtime from CDN…");
      const sdk = await loadSdk(internal.sdkUrl);

      if (typeof sdk.loadLiteRtLm === "function") {
        // Optional hook if custom WASM directory is ever supplied later.
        // By default @litert-lm/core resolves its bundled WASM automatically.
      }

      const gpuBackend = sdk.Backend?.GPU ?? "gpu";

      const modelConfig = sourceType === "local"
        ? file
        : {
            url: internal.hfRepo || DEFAULT_HF_REPO,
            accessToken: String(accessToken).trim(),
          };

      const label = sourceType === "local"
        ? `Local file: ${file.name} (${formatBytes(file.size)})`
        : `${internal.hfRepo || DEFAULT_HF_REPO}`;

      progress(
        sourceType === "local"
          ? `Initializing MedGemma 2 E4B from ${file.name} on WebGPU (this can take 20–60s)…`
          : `Downloading & initializing ${internal.hfRepo || DEFAULT_HF_REPO} (~4.69 GB, first load may take several minutes)…`
      );

      let lastPctLogged = -10;
      const engineConfig = {
        model: modelConfig,
        backend: gpuBackend,
        maxNumTokens: internal.maxNumTokens,
        onModelLoadProgress: ({ loadedBytes, totalBytes }) => {
          if (!Number.isFinite(loadedBytes)) return;
          if (Number.isFinite(totalBytes) && totalBytes > 0) {
            const pct = Math.floor((loadedBytes / totalBytes) * 100);
            if (pct >= lastPctLogged + 5 || pct === 100) {
              lastPctLogged = pct;
              progress(`Downloading model: ${pct}% (${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)})`);
            }
          } else {
            progress(`Downloading model: ${formatBytes(loadedBytes)}…`);
          }
        },
      };

      // Only attach the vision encoder when Vision is enabled (avoids unnecessary
      // WASM memory usage and keeps audio disabled since AyuYukti does not send audio).
      if (internal.includeImages) {
        engineConfig.visionBackend = gpuBackend;
        engineConfig.maxVisionTokensPerImage = 280;
      }

      const engine = await sdk.Engine.create(engineConfig);

      internal.engine = engine;
      internal.sourceType = sourceType;
      internal.sourceLabel = label;
      setStatus("ready", `MedGemma 2 E4B ready on WebGPU (${gpu.adapterName})`, null);
      return getSnapshot();
    } catch (err) {
      internal.engine = null;
      const errMsg = formatLoadError(err, sourceType);
      setStatus("error", errMsg, errMsg);
      throw new Error(errMsg);
    }
  }

  function formatLoadError(err, sourceType) {
    const raw = redactSecrets(err?.message || String(err));
    if (sourceType === "hf" && /401|403|unauthorized|forbidden|gated/i.test(raw)) {
      return `Hugging Face access denied (${raw}). Confirm you accepted the HAI-DEF terms at ${HF_TERMS_URL} and that your token has Read access.`;
    }
    if (/tflite_weights|external weight loader/i.test(raw)) {
      return `This .litertlm bundle uses external TFLiteWeights sections that the current LiteRT-LM WebAssembly runtime could not map (${raw}). Try unchecking Vision, switching to @litert-lm/core@0.21.0+ (or latest nightly) under Advanced Settings, or running MedGemma via a native server (litert-lm serve / vLLM / Ollama).`;
    }
    if (/out of memory|oom|allocation|buffer/i.test(raw)) {
      return `Not enough GPU/system memory (${raw}). Try setting Context Window to 4096 tokens, unchecking Vision, closing other tabs, or using a device with 8 GB+ VRAM / 12 GB+ RAM.`;
    }
    if (/failed to fetch|networkerror|import/i.test(raw)) {
      return `Network/module load failed (${raw}). If offline, use a local .litertlm file and ensure @litert-lm/core is cached or reachable.`;
    }
    return `Failed to initialize MedGemma 2 E4B: ${raw}`;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 10 || i === 0 ? 0 : 2)} ${units[i]}`;
  }

  async function sourceToBlob(src) {
    if (!src) return null;
    try {
      const resp = await fetch(src);
      if (!resp.ok) return null;
      return await resp.blob();
    } catch {
      return null;
    }
  }

  function buildPatientContext(sc, helpers = {}) {
    const deriveVitals = helpers.deriveVitals;
    const classifyLab = helpers.classifyLab;
    const classifyEcg = helpers.classifyEcg;

    const v = sc.vitals || {};
    const d = typeof deriveVitals === "function" ? deriveVitals(v) : { map: null, bmi: null, bmiCat: "", flags: {} };
    const labs = Array.isArray(sc.labs)
      ? sc.labs.map((l) => (typeof classifyLab === "function" ? classifyLab(l) : l))
      : [];
    const ecgC = typeof classifyEcg === "function" ? classifyEcg(sc.ecg) : { status: "unknown", flags: [] };

    const lines = [
      `PATIENT: ${sc.patient.full_name} (${sc.patient.age} yrs, ${sc.patient.sex}, ID: ${sc.patient.mrn})`,
      `VISIT DATE: ${sc.encounterDate}`,
      `CHIEF COMPLAINT: ${sc.chiefComplaint}`,
      `ALLERGIES: ${sc.patient.allergies || "None documented"}`,
      `MEDICAL HISTORY: ${sc.patient.medical_history || "None documented"}`,
    ];
    if (sc.clinicalNotes) lines.push(`CLINICAL NOTES: ${sc.clinicalNotes}`);

    lines.push(
      "",
      "KIOSK VITALS:",
      `- Blood Pressure: ${v.bp_systolic ?? "—"}/${v.bp_diastolic ?? "—"} mmHg (MAP ${d.map ?? "—"}, flag: ${d.flags?.bp || "—"})`,
      `- Heart Rate: ${v.heart_rate ?? "—"} bpm (flag: ${d.flags?.hr || "—"})`,
      `- SpO2: ${v.spo2 ?? "—"}% (${v.spo2 != null && v.spo2 < 95 ? "REDUCED/LOW" : "normal"})`,
      `- Temperature: ${v.temperature_c ?? "—"} °C (flag: ${d.flags?.temp || "—"})`,
      `- Respiratory Rate: ${v.respiratory_rate ?? "—"}/min`,
      `- Weight/Height/BMI: ${v.weight_kg ?? "—"} kg / ${v.height_cm ?? "—"} cm / BMI ${d.bmi ?? "—"} (${d.bmiCat || "—"})`
    );

    if (labs.length) {
      lines.push("", `BLOOD REPORT (${labs.length} markers):`);
      labs.forEach((l) => {
        const ref = l.low != null ? ` [ref ${l.low}–${l.high}]` : "";
        const flag = l.flag && l.flag !== "normal" && l.flag !== "unknown" ? ` **${String(l.flag).toUpperCase().replace(/_/g, " ")}**` : "";
        lines.push(`- ${l.name} (${l.category || "General"}): ${l.value} ${l.unit || ""}${ref}${flag}`);
      });
    }

    if (sc.ecg) {
      lines.push(
        "",
        `12-LEAD ECG (status: ${String(ecgC.status || "—").toUpperCase()}${ecgC.flags?.length ? `, flags: ${ecgC.flags.join(", ")}` : ""}):`,
        `- Rhythm: ${sc.ecg.rhythm} | HR: ${sc.ecg.hr} bpm | PR: ${sc.ecg.prMs} ms | QRS: ${sc.ecg.qrsMs} ms | QTc: ${sc.ecg.qtcMs} ms`,
        `- ST/T-Wave: ${sc.ecg.stSegment || "—"} | Axis: ${sc.ecg.axis || "—"}`,
        `- Interpretation: ${sc.ecg.interpretation || "—"}`
      );
    }

    if (sc.scans?.length) {
      lines.push("", `RADIOLOGY STUDIES & WRITTEN REPORTS (${sc.scans.length}):`);
      sc.scans.forEach((s, idx) => {
        lines.push(
          `${idx + 1}. ${s.modality} — ${s.bodyRegion} (status: ${s.reportStatus || "info"})`,
          `   Findings: ${s.reportFindings || "—"}`,
          `   Impression: ${s.reportImpression || "—"}`
        );
      });
    }

    if (sc.history?.length) {
      lines.push("", `LONGITUDINAL HISTORY (${sc.history.length} visits):`);
      sc.history.forEach((h) => {
        const extra = Object.entries(h)
          .filter(([k, val]) => !["date", "complaint", "bp_sys", "bp_dia", "spo2", "bmi"].includes(k) && val != null)
          .map(([k, val]) => `${k} ${val}`)
          .join(", ");
        lines.push(`- ${h.date}: ${h.complaint} | BP ${h.bp_sys}/${h.bp_dia}, SpO2 ${h.spo2}%, BMI ${h.bmi}${extra ? `, ${extra}` : ""}`);
      });
    }

    return lines.join("\n");
  }

  async function collectScenarioImageBlobs(sc, maxImages = 3) {
    const items = [];
    if (sc.ecg?.src) {
      const blob = await sourceToBlob(sc.ecg.src);
      if (blob) items.push({ label: "12-Lead ECG trace", blob });
    }
    for (const s of sc.scans || []) {
      if (items.length >= maxImages) break;
      const blob = await sourceToBlob(s.src);
      if (blob) items.push({ label: `${s.modality} — ${s.bodyRegion}`, blob });
    }
    return items;
  }

  function extractChunkText(chunk) {
    if (!chunk) return { text: "", thought: "" };
    let text = "";
    let thought = "";

    if (typeof chunk.content === "string") {
      text += chunk.content;
    } else if (Array.isArray(chunk.content)) {
      for (const item of chunk.content) {
        if (typeof item === "string") text += item;
        else if (item?.type === "text" && typeof item.text === "string") text += item.text;
        else if (item?.type === "thought" && typeof item.text === "string") thought += item.text;
      }
    }

    if (chunk.channels?.thought) {
      if (typeof chunk.channels.thought === "string") thought += chunk.channels.thought;
      else if (Array.isArray(chunk.channels.thought)) {
        thought += chunk.channels.thought.map((x) => (typeof x === "string" ? x : x?.text || "")).join("");
      }
    }
    return { text, thought };
  }

  function buildConversationConfig(systemInstruction, { enableThinking, maxOutputTokens = 2048, temperature = 0.25 } = {}) {
    const sdk = internal.sdk;
    const cfg = {
      preface: {
        messages: [{ role: "system", content: systemInstruction }],
        extra_context: { enable_thinking: Boolean(enableThinking) },
      },
      sessionConfig: {
        maxOutputTokens,
      },
    };
    if (sdk?.SamplerType?.TOP_P != null) {
      cfg.sessionConfig.samplerParams = {
        type: sdk.SamplerType.TOP_P,
        temperature,
        p: 0.9,
        k: 40,
      };
    }
    return cfg;
  }

  async function runConversationStream(config, messagePayload, { onText, onThought } = {}) {
    if (!internal.engine) throw new Error("MedGemma 2 E4B is not loaded.");
    cancelGeneration();

    const conv = await internal.engine.createConversation(config);
    internal.activeConversation = conv;
    emit();

    let fullText = "";
    let fullThought = "";
    try {
      const stream = conv.sendMessageStreaming(messagePayload);
      for await (const chunk of stream) {
        if (internal.activeConversation !== conv) break;
        const { text, thought } = extractChunkText(chunk);
        if (thought) {
          fullThought += thought;
          if (typeof onThought === "function") onThought(fullThought, thought);
        }
        if (text) {
          fullText += text;
          if (typeof onText === "function") onText(fullText, text);
        }
      }

      if (typeof conv.getBenchmarkInfo === "function") {
        try {
          const info = await conv.getBenchmarkInfo();
          internal.lastBenchmark = {
            prefillTokPerSec: info?.lastPrefillTokensPerSecond ? Math.round(info.lastPrefillTokensPerSecond * 10) / 10 : null,
            decodeTokPerSec: info?.lastDecodeTokensPerSecond ? Math.round(info.lastDecodeTokensPerSecond * 10) / 10 : null,
          };
        } catch { /* ignore */ }
      }
    } finally {
      if (internal.activeConversation === conv) {
        internal.activeConversation = null;
        emit();
      }
      try { await conv.delete?.(); } catch { /* ignore */ }
    }

    return { text: fullText.trim(), thought: fullThought.trim(), benchmark: internal.lastBenchmark };
  }

  function parseSynthesisJson(rawText, sc, helpers) {
    const cleaned = String(rawText || "").trim();
    const fallback = helpers?.buildDemoAnalysis ? helpers.buildDemoAnalysis(sc) : {
      overallRisk: "Elevated",
      redFlags: [],
      conditions: [],
      findings: [],
      imagingObs: [],
      steps: [],
    };

    // Attempt to locate JSON object in fenced block or raw text
    let candidate = null;
    const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) candidate = fence[1].trim();
    else {
      const firstBrace = cleaned.indexOf("{");
      const lastBrace = cleaned.lastIndexOf("}");
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        candidate = cleaned.slice(firstBrace, lastBrace + 1);
      }
    }

    let parsed = null;
    if (candidate) {
      try { parsed = JSON.parse(candidate); } catch { parsed = null; }
    }

    const allowedRisks = new Set(["Urgent", "Elevated", "Moderate", "Low"]);
    if (parsed && typeof parsed === "object") {
      const riskRaw = String(parsed.overallRisk || parsed.priority || "").trim();
      const overallRisk = [...allowedRisks].find((r) => r.toLowerCase() === riskRaw.toLowerCase()) || fallback.overallRisk;
      return {
        generatedAt: new Date().toLocaleString(),
        mode: "medgemma-webgpu",
        modelLabel: "MedGemma 2 E4B (WebGPU)",
        overallRisk,
        summary: String(parsed.summary || "").trim() || fallback.summary,
        redFlags: Array.isArray(parsed.redFlags) ? parsed.redFlags.map(String).filter(Boolean) : fallback.redFlags,
        conditions: Array.isArray(parsed.conditions)
          ? parsed.conditions.map((c) => ({
              name: String(c?.name || "Finding").trim(),
              level: /^high$/i.test(c?.level) ? "High" : "Moderate",
              rationale: String(c?.rationale || "").trim(),
            }))
          : fallback.conditions,
        findings: fallback.findings,
        imagingObs: Array.isArray(parsed.imagingObs)
          ? parsed.imagingObs.map((o) => ({
              modality: String(o?.modality || "Study"),
              region: String(o?.region || ""),
              text: String(o?.text || o?.summary || ""),
            }))
          : fallback.imagingObs,
        steps: Array.isArray(parsed.steps) ? parsed.steps.map(String).filter(Boolean) : fallback.steps,
        rawText: cleaned,
      };
    }

    return {
      generatedAt: new Date().toLocaleString(),
      mode: "medgemma-webgpu",
      modelLabel: "MedGemma 2 E4B (WebGPU)",
      overallRisk: fallback.overallRisk,
      summary: cleaned || fallback.summary,
      redFlags: fallback.redFlags,
      conditions: fallback.conditions,
      findings: fallback.findings,
      imagingObs: fallback.imagingObs,
      steps: fallback.steps,
      rawText: cleaned,
      isNarrative: true,
    };
  }

  async function runSynthesis(sc, { helpers = {}, includeImages = internal.includeImages, onText, onThought, onStatus } = {}) {
    if (!internal.engine) throw new Error("MedGemma 2 E4B is not loaded.");
    const contextText = buildPatientContext(sc, helpers);

    const prompt = [
      "Perform a thorough cross-modal clinical synthesis of the patient record below.",
      "Respond ONLY with a valid JSON object using this exact schema (no markdown commentary outside the JSON):",
      "{",
      '  "overallRisk": "Urgent" | "Elevated" | "Moderate" | "Low",',
      '  "summary": "2-4 sentence integrated clinical summary weaving together vitals, labs, ECG, radiology, and longitudinal trends.",',
      '  "redFlags": ["Concise priority alert string", ...],',
      '  "conditions": [',
      '    { "name": "Condition or pattern", "level": "High" | "Moderate", "rationale": "Cross-modal evidence supporting this." }',
      "  ],",
      '  "imagingObs": [',
      '    { "modality": "X-ray|CT|MRI|Ultrasound", "region": "Body region", "text": "Key correlation with vitals/labs/ECG." }',
      "  ],",
      '  "steps": ["Actionable next step for clinician review (note allergies where relevant)", ...]',
      "}",
      "",
      "PATIENT RECORD:",
      contextText,
    ].join("\n");

    let messagePayload = prompt;
    if (includeImages) {
      if (typeof onStatus === "function") onStatus("Preparing ECG & radiology images for MedGemma vision encoder…");
      const imgs = await collectScenarioImageBlobs(sc, 3);
      if (imgs.length) {
        const content = [];
        imgs.forEach((img) => {
          content.push({ type: "image", data: img.blob });
        });
        content.push({
          type: "text",
          text: `Attached images in order: ${imgs.map((x, i) => `(${i + 1}) ${x.label}`).join(", ")}.\n\n${prompt}`,
        });
        messagePayload = { role: "user", content };
      }
    }

    if (typeof onStatus === "function") onStatus("Running on-device MedGemma 2 E4B inference on WebGPU…");
    const cfg = buildConversationConfig(SYSTEM_PROMPT, {
      enableThinking: internal.enableThinking,
      maxOutputTokens: 2048,
      temperature: 0.2,
    });

    const result = await runConversationStream(cfg, messagePayload, { onText, onThought });
    const parsed = parseSynthesisJson(result.text, sc, helpers);
    parsed.thought = result.thought || "";
    parsed.benchmark = result.benchmark || null;
    parsed.usedImages = Boolean(includeImages);
    return parsed;
  }

  async function runChat(sc, chatHistory, userText, { helpers = {}, includeImages = false, onText, onThought } = {}) {
    if (!internal.engine) throw new Error("MedGemma 2 E4B is not loaded.");
    const contextText = buildPatientContext(sc, helpers);
    const recent = (chatHistory || [])
      .filter((m) => m && (m.role === "user" || m.role === "assistant") && m.text)
      .slice(-6)
      .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`)
      .join("\n");

    const sys = [
      SYSTEM_PROMPT,
      "",
      "ACTIVE PATIENT RECORD (ground every answer strictly in this data):",
      contextText,
    ].join("\n");

    const promptText = recent
      ? `Recent conversation:\n${recent}\n\nUser question: ${userText}\n\nRespond clearly and concisely using bullet points and **bold** labels where helpful.`
      : `${userText}\n\nRespond clearly and concisely using bullet points and **bold** labels where helpful.`;

    let messagePayload = promptText;
    if (includeImages) {
      const imgs = await collectScenarioImageBlobs(sc, 2);
      if (imgs.length) {
        const content = imgs.map((img) => ({ type: "image", data: img.blob }));
        content.push({
          type: "text",
          text: `Attached images in order: ${imgs.map((x, i) => `(${i + 1}) ${x.label}`).join(", ")}.\n\n${promptText}`,
        });
        messagePayload = { role: "user", content };
      }
    }

    const cfg = buildConversationConfig(sys, {
      enableThinking: internal.enableThinking,
      maxOutputTokens: 1024,
      temperature: 0.35,
    });

    return runConversationStream(cfg, messagePayload, { onText, onThought });
  }

  async function analyzeCapturedImage(dataUrl, category, { modality = "", region = "", onText } = {}) {
    if (!internal.engine) throw new Error("MedGemma 2 E4B is not loaded.");
    const blob = await sourceToBlob(dataUrl);
    if (!blob) throw new Error("Could not prepare captured image for MedGemma vision.");

    const prompts = {
      vitals_monitor:
        "Read visible vital signs from this monitor photo. Output concise key-value lines (BP systolic/diastolic, HR, SpO2, Temp, Resp Rate) using ONLY clearly visible digits; mark unreadable fields as 'unclear'.",
      blood_report:
        "Extract visible blood test parameter names, numeric values, and units from this lab report photo, one per line as 'Parameter: Value Unit'. Do not guess blurred entries.",
      ecg:
        "Describe this ECG strip briefly for clinician review: estimated rhythm, rate if readable, PR/QRS/QTc if labeled, ST/T-wave observations, and any caveats about image quality.",
      radiology_image:
        `Briefly describe observable preliminary findings in this ${modality || "radiology"} image (${region || "region unspecified"}) for clinician correlation, noting limitations of photo capture.`,
      radiology_report:
        `Extract the written Findings and Impression from this ${modality || "radiology"} report photo as:\nFindings: ...\nImpression: ...`,
    };

    const cfg = buildConversationConfig(SYSTEM_PROMPT, {
      enableThinking: false,
      maxOutputTokens: 512,
      temperature: 0.15,
    });

    const payload = {
      role: "user",
      content: [
        { type: "image", data: blob },
        { type: "text", text: prompts[category] || "Describe this clinical image concisely for clinician review." },
      ],
    };

    return runConversationStream(cfg, payload, { onText });
  }

  window.MedGemmaEngine = {
    DEFAULT_SDK_URL,
    DEFAULT_HF_REPO,
    HF_TERMS_URL,
    getSnapshot,
    subscribe,
    getSessionToken,
    updatePreferences,
    checkWebGPU,
    loadModel,
    unloadModel,
    cancelGeneration,
    buildPatientContext,
    runSynthesis,
    runChat,
    analyzeCapturedImage,
  };
})();
