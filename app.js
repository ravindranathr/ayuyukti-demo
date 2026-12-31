/* AyuYukti (आयुयुक्ति) — Offline-First Demo PWA */

const STORAGE_KEY = "ayuyukti_demo_pwa_state_v2";

let deferredInstallPrompt = null;
let tourIndex = 0;

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.scenarios?.length) return parsed;
    }
  } catch { /* ignore */ }
  return {
    scenarios: clone(window.DEFAULT_SCENARIOS),
    activeId: window.DEFAULT_SCENARIOS[0].id,
    activeTab: "overview",
    analyses: {},
  };
}

let state = loadState();
let isStreaming = false;
let streamLog = [];
let liveStreamText = "";
let liveThoughtText = "";
let modelSourceMode = "local";
let chatAttachImages = false;
let modelLoadLog = [];

function mgSnapshot() {
  return window.MedGemmaEngine?.getSnapshot?.() || {
    status: "idle",
    isReady: false,
    isGenerating: false,
    statusMessage: "Simulated mode active",
    error: null,
    maxNumTokens: 8192,
    enableThinking: false,
    includeImages: false,
    webgpu: { checked: false, supported: false, adapterName: "", reason: "" },
  };
}

function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* ignore quota */ }
}

function activeScenario() {
  return state.scenarios.find((s) => s.id === state.activeId) || state.scenarios[0];
}

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function toast(msg, type = "ok", opts = null) {
  const stack = document.getElementById("toastStack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const textSpan = document.createElement("span");
  textSpan.textContent = msg;
  el.appendChild(textSpan);

  let timer = null;
  if (opts?.undoLabel && typeof opts.onUndo === "function") {
    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "toast-undo";
    undoBtn.textContent = opts.undoLabel;
    undoBtn.addEventListener("click", () => {
      if (timer) clearTimeout(timer);
      el.remove();
      opts.onUndo();
    });
    el.appendChild(undoBtn);
  }
  stack.appendChild(el);
  timer = setTimeout(() => el.remove(), opts?.duration || (opts?.onUndo ? 6000 : 3400));
}

function ensureEcg(sc) {
  if (!sc.ecg) {
    sc.ecg = {
      src: "./assets/demo-ecg-normal.png",
      rhythm: "Normal Sinus Rhythm",
      hr: 78,
      prMs: 160,
      qrsMs: 90,
      qtcMs: 410,
      stSegment: "Isoelectric",
      axis: "Normal",
      interpretation: "",
    };
  }
  return sc.ecg;
}

function computeScenarioFingerprint(sc) {
  const payload = {
    vitals: sc.vitals || {},
    labs: (sc.labs || []).map((l) => [l.name, Number(l.value)]),
    ecg: sc.ecg ? [
      sc.ecg.rhythm, sc.ecg.hr, sc.ecg.prMs, sc.ecg.qrsMs, sc.ecg.qtcMs,
      sc.ecg.stSegment, sc.ecg.axis, sc.ecg.interpretation,
    ] : null,
    scans: (sc.scans || []).map((s) => [s.id, s.modality, s.bodyRegion, s.reportFindings || "", s.reportImpression || ""]),
  };
  const str = JSON.stringify(payload);
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function isAnalysisStale(sc) {
  const anl = state.analyses?.[sc.id];
  if (!anl || !anl.fingerprint) return false;
  return anl.fingerprint !== computeScenarioFingerprint(sc);
}

function updateStaleIndicators() {
  const stale = isAnalysisStale(activeScenario());
  const dDot = document.getElementById("analysisStaleDot");
  const mDot = document.getElementById("mobileAnalysisStaleDot");
  if (dDot) dDot.hidden = !stale;
  if (mDot) mDot.hidden = !stale;
}

// ---------- Clinical Classification Helpers ----------
function classifyLab(input) {
  const rawName = String(input.name || "").trim();
  const key = rawName.toLowerCase();
  let canon = rawName;
  let ref = null;
  for (const [k, info] of Object.entries(window.LAB_REFS)) {
    if (k.toLowerCase() === key || info.aliases.includes(key)) {
      canon = k;
      ref = info;
      break;
    }
  }
  const value = Number(input.value);
  const unit = input.unit || ref?.unit || "";
  const category = input.category || ref?.category || "General";
  const low = ref ? ref.low : null;
  const high = ref ? ref.high : null;
  let flag = "unknown";
  if (ref) {
    if (ref.critLow != null && value < ref.critLow) flag = "critical_low";
    else if (ref.critHigh != null && value > ref.critHigh) flag = "critical_high";
    else if (low != null && value < low) flag = "low";
    else if (high != null && value > high) flag = "high";
    else flag = "normal";
  }
  return { name: canon, value, unit, category, low, high, flag };
}

function deriveVitals(v) {
  const out = { map: null, bmi: null, bmiCat: "", flags: {} };
  if (v.bp_systolic != null && v.bp_diastolic != null) {
    out.map = Math.round((v.bp_systolic + 2 * v.bp_diastolic) / 3);
    if (v.bp_systolic >= 180 || v.bp_diastolic >= 120) out.flags.bp = "critical";
    else if (v.bp_systolic >= 140 || v.bp_diastolic >= 90) out.flags.bp = "high";
    else if (v.bp_systolic >= 130 || v.bp_diastolic >= 80) out.flags.bp = "elevated";
    else if (v.bp_systolic < 90 || v.bp_diastolic < 60) out.flags.bp = "low";
    else out.flags.bp = "normal";
  }
  if (v.heart_rate != null) {
    out.flags.hr = (v.heart_rate > 120 || v.heart_rate < 45) ? "critical" : (v.heart_rate > 100 ? "high" : (v.heart_rate < 60 ? "low" : "normal"));
  }
  if (v.spo2 != null) {
    out.flags.spo2 = v.spo2 < 90 ? "critical" : (v.spo2 < 95 ? "high" : "normal");
  }
  if (v.temperature_c != null) {
    out.flags.temp = v.temperature_c >= 39.5 ? "critical" : (v.temperature_c >= 37.8 ? "warning" : "normal");
  }
  if (v.weight_kg && v.height_cm) {
    const bmi = v.weight_kg / ((v.height_cm / 100) ** 2);
    out.bmi = Math.round(bmi * 10) / 10;
    out.bmiCat = bmi < 18.5 ? "Underweight" : bmi < 25 ? "Normal" : bmi < 30 ? "Overweight" : "Obese";
    out.flags.bmi = bmi >= 30 ? "high" : bmi >= 25 ? "elevated" : bmi < 18.5 ? "low" : "normal";
  }
  return out;
}

function classifyEcg(ecg) {
  const flags = [];
  if (!ecg) return { status: "info", flags };
  if (ecg.hr > 100) flags.push("Tachycardia");
  if (ecg.hr < 60) flags.push("Bradycardia");
  if (ecg.qtcMs > 460) flags.push("Prolonged QTc");
  if (ecg.prMs > 200) flags.push("Prolonged PR");
  if (ecg.qrsMs > 120) flags.push("Wide QRS");
  const stLow = (ecg.stSegment || "").toLowerCase();
  const rhythmLow = (ecg.rhythm || "").toLowerCase();
  if (stLow.includes("depression") || stLow.includes("elevation") || stLow.includes("inversion")) {
    flags.push("ST-T Change");
  }
  if (rhythmLow.includes("fibrillation") || rhythmLow.includes("flutter")) {
    flags.push("Arrhythmia");
  }
  let status = "normal";
  if (flags.includes("ST-T Change") || flags.includes("Arrhythmia") || flags.includes("Prolonged QTc")) status = "critical";
  else if (flags.length > 0) status = "warning";
  return { status, flags };
}

function badge(flag, label = null) {
  const f = (flag || "info").toLowerCase();
  return `<span class="badge b-${esc(f)}">${esc((label || f).replace(/_/g, " "))}</span>`;
}

// ---------- PWA Setup ----------
function setupPWA() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const btn = document.getElementById("installBtn");
    if (btn) btn.textContent = "⬇ Install AyuYukti Now";
  });
  window.addEventListener("online", updateOnlineBadge);
  window.addEventListener("offline", updateOnlineBadge);
  updateOnlineBadge();
}

function updateOnlineBadge() {
  const el = document.getElementById("offlineBadge");
  if (!el) return;
  el.textContent = navigator.onLine ? "● Offline-Ready" : "● Running Offline";
}

async function triggerInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === "accepted") toast("AyuYukti installed to your device!", "ok");
    deferredInstallPrompt = null;
  } else {
    toast("To install: browser menu → 'Install app' (Chrome/Edge) or Share → 'Add to Home Screen' (iOS).", "ok");
  }
}

// ---------- Drawer, Modals & Confirm Dialog ----------
let lastFocusedEl = null;
let confirmCallback = null;

function syncBodyScrollLock() {
  const anyModal = Boolean(document.querySelector(".modal-backdrop:not([hidden])"));
  const drawerOpen = !document.getElementById("mobileDrawer")?.hidden;
  document.body.classList.toggle("modal-open", anyModal || drawerOpen);
}

function openMobileDrawer() {
  lastFocusedEl = document.activeElement;
  document.getElementById("mobileDrawerBackdrop").hidden = false;
  const drawer = document.getElementById("mobileDrawer");
  drawer.hidden = false;
  document.getElementById("openMobileMenuBtn")?.setAttribute("aria-expanded", "true");
  syncBodyScrollLock();
  drawer.querySelector("button")?.focus();
}

function closeMobileDrawer() {
  const drawer = document.getElementById("mobileDrawer");
  if (!drawer || drawer.hidden) return;
  drawer.hidden = true;
  document.getElementById("mobileDrawerBackdrop").hidden = true;
  document.getElementById("openMobileMenuBtn")?.setAttribute("aria-expanded", "false");
  syncBodyScrollLock();
  lastFocusedEl?.focus?.();
}

function openConfirmDialog({ title, message, okLabel = "Confirm", onConfirm }) {
  document.getElementById("confirmTitle").textContent = title || "Confirm Action";
  document.getElementById("confirmMessage").textContent = message || "Are you sure?";
  document.getElementById("confirmOkBtn").textContent = okLabel;
  confirmCallback = typeof onConfirm === "function" ? onConfirm : null;
  openModal("confirmModal");
}

// ---------- Global Bindings ----------
function bindGlobal() {
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });
  // Backdrop click closes modal
  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });
  // Escape key closes topmost open modal or drawer
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const openModals = [...document.querySelectorAll(".modal-backdrop:not([hidden])")];
    if (openModals.length) {
      closeModal(openModals[openModals.length - 1].id);
      return;
    }
    if (!document.getElementById("mobileDrawer")?.hidden) {
      closeMobileDrawer();
    }
  });

  // Confirm modal
  document.getElementById("confirmCancelBtn")?.addEventListener("click", () => {
    confirmCallback = null;
    closeModal("confirmModal");
  });
  document.getElementById("confirmOkBtn")?.addEventListener("click", () => {
    const fn = confirmCallback;
    confirmCallback = null;
    closeModal("confirmModal");
    if (fn) fn();
  });

  // Mobile drawer actions
  document.getElementById("openMobileMenuBtn")?.addEventListener("click", openMobileDrawer);
  document.getElementById("closeMobileMenuBtn")?.addEventListener("click", closeMobileDrawer);
  document.getElementById("mobileDrawerBackdrop")?.addEventListener("click", closeMobileDrawer);
  document.getElementById("mobileOpenModelBtn")?.addEventListener("click", () => { closeMobileDrawer(); openModelModal(); });
  document.getElementById("mobileExportBtn")?.addEventListener("click", () => { closeMobileDrawer(); openModal("exportModal"); });
  document.getElementById("mobileOpenTourBtn")?.addEventListener("click", () => { closeMobileDrawer(); tourIndex = 0; renderTour(); openModal("tourModal"); });
  document.getElementById("mobileOpenArchBtn")?.addEventListener("click", () => { closeMobileDrawer(); openModal("archModal"); });
  document.getElementById("mobileInstallBtn")?.addEventListener("click", () => { closeMobileDrawer(); triggerInstall(); });
  document.getElementById("mobileResetDemoBtn")?.addEventListener("click", () => { closeMobileDrawer(); promptResetDemo(); });

  document.getElementById("heroAnalyzeBtn").addEventListener("click", () => {
    switchTab("analysis");
    runSimulatedAnalysis();
  });
  document.getElementById("chatFab")?.addEventListener("click", () => switchTab("chat"));
  document.getElementById("openModelBtn").addEventListener("click", () => openModelModal());
  document.getElementById("topbarModelBtn")?.addEventListener("click", () => openModelModal());
  document.querySelectorAll("[data-model-src]").forEach((btn) => {
    btn.addEventListener("click", () => setModelSourceTab(btn.dataset.modelSrc));
  });
  document.getElementById("modelContextWindow").addEventListener("change", (e) => {
    window.MedGemmaEngine?.updatePreferences({ maxNumTokens: Number(e.target.value) });
  });
  document.getElementById("modelIncludeImages").addEventListener("change", (e) => {
    window.MedGemmaEngine?.updatePreferences({ includeImages: e.target.checked });
  });
  document.getElementById("modelEnableThinking").addEventListener("change", (e) => {
    window.MedGemmaEngine?.updatePreferences({ enableThinking: e.target.checked });
  });
  document.getElementById("loadModelBtn").addEventListener("click", handleLoadModelClick);
  document.getElementById("unloadModelBtn").addEventListener("click", handleUnloadModelClick);
  document.getElementById("openCameraBtn").addEventListener("click", () => openCameraModal());
  document.getElementById("camCategory").addEventListener("change", updateCameraUiForCategory);
  document.getElementById("camShutterBtn").addEventListener("click", captureFromLiveVideo);
  document.getElementById("camFlipBtn").addEventListener("click", flipCamera);
  document.getElementById("camRetakeBtn").addEventListener("click", resetCameraToLive);
  document.getElementById("camAttachOnlyBtn").addEventListener("click", () => commitCapturedPhoto(false));
  document.getElementById("camAnalyzeBtn").addEventListener("click", startExtractAndReview);
  document.getElementById("camBackToPhotoBtn")?.addEventListener("click", backToPhotoReview);
  document.getElementById("camSaveOnlyBtn")?.addEventListener("click", () => saveReviewedCapture(false));
  document.getElementById("camSaveAndAnalyzeBtn")?.addEventListener("click", () => saveReviewedCapture(true));
  document.getElementById("camFileInput").addEventListener("change", handleNativeCameraFile);
  document.getElementById("exportReportBtn")?.addEventListener("click", () => openModal("exportModal"));
  document.getElementById("dlHtmlBtn").addEventListener("click", () => exportReport("html"));
  document.getElementById("dlMdBtn").addEventListener("click", () => exportReport("md"));
  document.getElementById("dlJsonBtn").addEventListener("click", () => exportReport("json"));
  document.getElementById("triggerPrintBtn")?.addEventListener("click", () => window.print());
  document.getElementById("openArchBtn").addEventListener("click", () => openModal("archModal"));
  document.getElementById("installBtn").addEventListener("click", triggerInstall);
  document.getElementById("resetDemoBtn").addEventListener("click", promptResetDemo);

  // Guided Tour
  document.getElementById("openTourBtn").addEventListener("click", () => { tourIndex = 0; renderTour(); openModal("tourModal"); });
  document.getElementById("tourPrevBtn").addEventListener("click", () => { if (tourIndex > 0) { tourIndex--; renderTour(); } });
  document.getElementById("tourNextBtn").addEventListener("click", () => {
    if (tourIndex < window.TOUR_STEPS.length - 1) { tourIndex++; renderTour(); }
    else { closeModal("tourModal"); toast("Walkthrough complete — ready for customer Q&A!", "ok"); }
  });

  // Viewer controls
  ["vBright", "vContrast", "vZoom", "vInvert", "vAnnot"].forEach((id) => {
    document.getElementById(id).addEventListener("input", applyViewer);
  });
  document.getElementById("vReset").addEventListener("click", () => {
    document.getElementById("vBright").value = 100;
    document.getElementById("vContrast").value = 100;
    document.getElementById("vZoom").value = 100;
    document.getElementById("vInvert").checked = false;
    document.getElementById("vAnnot").checked = true;
    applyViewer();
  });
}

function promptResetDemo() {
  openConfirmDialog({
    title: "Reset Demo Data",
    message: "Reset all AyuYukti demo patients, edits, captured photos, AI summaries, and chats back to clean defaults?",
    okLabel: "Reset Everything",
    onConfirm: () => {
      localStorage.removeItem(STORAGE_KEY);
      state = loadState();
      renderAll();
      toast("Demo reset to clean defaults.", "ok");
    },
  });
}

function setModelSourceTab(src) {
  modelSourceMode = src === "hf" ? "hf" : "local";
  document.querySelectorAll("[data-model-src]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.modelSrc === modelSourceMode);
  });
  document.getElementById("modelPaneLocal").hidden = modelSourceMode !== "local";
  document.getElementById("modelPaneHf").hidden = modelSourceMode !== "hf";
}

function updateModelProgressFromMessage(msg) {
  const wrap = document.getElementById("modelProgressWrap");
  const label = document.getElementById("modelProgressLabel");
  const pctEl = document.getElementById("modelProgressPct");
  const bar = document.getElementById("modelProgressBar");
  if (!wrap || !label || !pctEl || !bar) return;
  const text = String(msg || "");
  const m = text.match(/(\d{1,3})%/);
  if (m) {
    const pct = Math.max(0, Math.min(100, Number(m[1])));
    wrap.hidden = false;
    label.textContent = text;
    pctEl.textContent = `${pct}%`;
    bar.style.width = `${pct}%`;
  } else if (/ready for on-device|loaded on webgpu/i.test(text)) {
    wrap.hidden = false;
    label.textContent = "Model loaded and ready";
    pctEl.textContent = "100%";
    bar.style.width = "100%";
  } else if (/starting|loading|initializing|downloading/i.test(text)) {
    wrap.hidden = false;
    label.textContent = text;
    if (bar.style.width === "0%") pctEl.textContent = "…";
  }
}

function appendModelLog(msg) {
  const ts = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const safeMsg = String(msg ?? "").replace(/hf_[A-Za-z0-9_]{8,}/g, "hf_[REDACTED]");
  modelLoadLog.push(`[${ts}] ${safeMsg}`);
  if (modelLoadLog.length > 30) modelLoadLog.shift();
  const details = document.getElementById("modelLogDetails");
  if (details) details.hidden = false;
  const el = document.getElementById("modelLog");
  if (el) {
    el.textContent = modelLoadLog.join("\n");
    el.scrollTop = el.scrollHeight;
  }
  updateModelProgressFromMessage(safeMsg);
}

async function openModelModal() {
  const tokenInput = document.getElementById("modelHfToken");
  const rememberEl = document.getElementById("modelRememberToken");
  const savedSessionToken = window.MedGemmaEngine?.getSessionToken?.() || "";
  if (savedSessionToken && !tokenInput.value) {
    tokenInput.value = savedSessionToken;
    rememberEl.checked = true;
  }
  const snap = mgSnapshot();
  document.getElementById("modelContextWindow").value = String(snap.maxNumTokens || 8192);
  document.getElementById("modelIncludeImages").checked = Boolean(snap.includeImages);
  document.getElementById("modelEnableThinking").checked = Boolean(snap.enableThinking);
  document.getElementById("modelSdkUrl").value = snap.sdkUrl || window.MedGemmaEngine?.DEFAULT_SDK_URL || "";
  document.getElementById("modelHfRepo").value = snap.hfRepo || window.MedGemmaEngine?.DEFAULT_HF_REPO || "";
  renderMedGemmaStatus(snap);
  openModal("modelModal");
  if (window.MedGemmaEngine && !snap.webgpu.checked) {
    await window.MedGemmaEngine.checkWebGPU();
  }
}

async function handleLoadModelClick() {
  if (!window.MedGemmaEngine) return toast("MedGemma engine module failed to load.", "err");
  const btn = document.getElementById("loadModelBtn");
  const fileInput = document.getElementById("modelLocalFile");
  const file = fileInput?.files?.[0] || null;
  const accessToken = document.getElementById("modelHfToken")?.value.trim() || "";
  const rememberToken = Boolean(document.getElementById("modelRememberToken")?.checked);
  const hfRepo = document.getElementById("modelHfRepo")?.value.trim() || "";
  const sdkUrl = document.getElementById("modelSdkUrl")?.value.trim() || "";
  const maxNumTokens = Number(document.getElementById("modelContextWindow")?.value || 8192);
  const includeImages = Boolean(document.getElementById("modelIncludeImages")?.checked);
  const enableThinking = Boolean(document.getElementById("modelEnableThinking")?.checked);

  modelLoadLog = [];
  btn.disabled = true;
  appendModelLog(
    modelSourceMode === "local"
      ? `Starting local WebGPU load${file ? `: ${file.name}` : ""}…`
      : `Starting Hugging Face WebGPU load: ${hfRepo}…`
  );

  try {
    await window.MedGemmaEngine.loadModel({
      sourceType: modelSourceMode,
      file,
      accessToken,
      rememberToken,
      hfRepo,
      sdkUrl,
      maxNumTokens,
      includeImages,
      enableThinking,
      onProgress: (msg) => appendModelLog(msg),
    });
    appendModelLog("MedGemma 2 E4B is ready for on-device inference!");
    toast("MedGemma 2 E4B loaded on WebGPU!", "ok");
    if (state.activeTab === "analysis" || state.activeTab === "chat") renderView();
  } catch (err) {
    appendModelLog(`ERROR: ${err?.message || String(err)}`);
    toast(err?.message || "Failed to load MedGemma 2 E4B.", "err");
  } finally {
    btn.disabled = false;
  }
}

async function handleUnloadModelClick() {
  if (!window.MedGemmaEngine) return;
  await window.MedGemmaEngine.unloadModel();
  appendModelLog("Model unloaded. Returned to simulated demo mode.");
  toast("MedGemma unloaded — switched back to simulated mode.", "ok");
  if (state.activeTab === "analysis" || state.activeTab === "chat") renderView();
}

function renderMedGemmaStatus(snap) {
  const isReady = snap.isReady;
  const isLoading = snap.status === "checking" || snap.status === "loading";
  const isError = snap.status === "error";

  // Top ribbon
  const ribbonPill = document.getElementById("ribbonPill");
  const ribbonText = document.getElementById("ribbonText");
  if (ribbonPill && ribbonText) {
    ribbonPill.classList.toggle("live", isReady);
    if (isReady) {
      ribbonPill.textContent = "LIVE MEDGEMMA 2 E4B";
      ribbonText.textContent = "On-device WebGPU inference active on synthetic patient data — preliminary outputs only, not medical advice.";
    } else {
      ribbonPill.textContent = "AYUYUKTI DEMO";
      ribbonText.textContent = "Simulated MedGemma experience with synthetic data (kiosk vitals · blood · ECG · radiology & reports) — not medical advice.";
    }
  }

  // Sync both desktop sidebar and mobile drawer edge cards
  [
    ["edgeCard", "edgeDot", "edgeTitle", "edgeSub", "openModelBtn"],
    ["mobileEdgeCard", "mobileEdgeDot", "mobileEdgeTitle", "mobileEdgeSub", "mobileOpenModelBtn"],
  ].forEach(([cardId, dotId, titleId, subId, btnId]) => {
    const card = document.getElementById(cardId);
    const dot = document.getElementById(dotId);
    const title = document.getElementById(titleId);
    const sub = document.getElementById(subId);
    const btn = document.getElementById(btnId);
    if (!card || !dot || !title || !sub || !btn) return;
    card.classList.toggle("live", isReady);
    card.classList.toggle("loading", isLoading);
    dot.className = `pulse-dot ${isReady ? "" : isLoading ? "amber" : isError ? "red" : "slate"}`;
    if (isReady) {
      title.textContent = "Live MedGemma 2 E4B";
      sub.innerHTML = `Running on-device via <strong>WebGPU</strong> (${snap.maxNumTokens} ctx${snap.includeImages ? " · Vision" : ""}${snap.enableThinking ? " · Reasoning" : ""}).`;
      btn.textContent = "Manage MedGemma (Live)";
    } else if (isLoading) {
      title.textContent = "Loading MedGemma…";
      sub.textContent = snap.statusMessage || "Initializing WebGPU runtime…";
      btn.textContent = "View Loading Progress";
    } else if (isError) {
      title.textContent = "MedGemma Load Error";
      sub.textContent = "Demo mode active as fallback. Tap to inspect error or retry.";
      btn.textContent = "Retry MedGemma Setup";
    } else {
      title.textContent = "Instant Demo Mode";
      sub.innerHTML = `Unites vitals, labs, ECG &amp; scans immediately. Optional live <strong>MedGemma 2 E4B</strong> (~4–5 GB RAM).`;
      btn.textContent = "Configure MedGemma";
    }
  });

  // Topbar compact button & mobile menu status dot
  const topDot = document.getElementById("topbarModelDot");
  const topLbl = document.getElementById("topbarModelLabel");
  const menuDot = document.getElementById("menuStatusDot");
  const statusClass = isReady ? "ready" : isLoading ? "loading" : isError ? "error" : "";
  if (topDot && topLbl) {
    topDot.className = `model-btn-dot ${statusClass}`;
    topLbl.textContent = isReady ? "MedGemma Live" : isLoading ? "Loading…" : "Demo Mode";
  }
  if (menuDot) menuDot.className = `menu-status-dot ${statusClass}`;

  // Progress bar visibility
  const progWrap = document.getElementById("modelProgressWrap");
  if (progWrap && !isLoading && !isReady && !isError) {
    progWrap.hidden = true;
  }

  // Camera modal callout
  const camCallout = document.getElementById("camInfoCallout");
  if (camCallout) {
    camCallout.innerHTML = isReady
      ? `<strong>Live MedGemma 2 E4B Vision Active:</strong> Captured photos stay 100% on your device. Tap <strong>Extract &amp; Review</strong> to inspect extracted readings before saving.`
      : `<strong>How this works:</strong> All photos stay 100% on your device. In simulated demo mode, extraction uses sample readings so you can test the review workflow. Load <strong>MedGemma 2 E4B (WebGPU)</strong> for live on-device vision analysis.`;
  }

  // Model modal banner & buttons
  const banner = document.getElementById("modelStatusBanner");
  const title = document.getElementById("modelStatusTitle");
  const desc = document.getElementById("modelStatusDesc");
  const statusBadge = document.getElementById("modelStatusBadge");
  const unloadBtn = document.getElementById("unloadModelBtn");
  const loadBtn = document.getElementById("loadModelBtn");
  if (banner && title && desc && statusBadge && unloadBtn && loadBtn) {
    banner.className = `model-status-banner ${isReady ? "ready" : isLoading ? "loading" : isError ? "error" : ""}`;
    if (isReady) {
      title.textContent = "MedGemma 2 E4B Ready (WebGPU)";
      const bench = snap.lastBenchmark?.decodeTokPerSec ? ` · Last decode: ${snap.lastBenchmark.decodeTokPerSec} tok/s` : "";
      desc.textContent = `${snap.sourceLabel || snap.statusMessage}${bench}`;
      statusBadge.className = "badge b-live";
      statusBadge.textContent = "LIVE WEBGPU";
      unloadBtn.hidden = false;
      loadBtn.textContent = "Reload Model";
    } else if (isLoading) {
      title.textContent = "Initializing MedGemma 2 E4B…";
      desc.textContent = snap.statusMessage;
      statusBadge.className = "badge b-warning";
      statusBadge.textContent = "LOADING";
      unloadBtn.hidden = true;
      loadBtn.disabled = true;
    } else if (isError) {
      title.textContent = "Could Not Load MedGemma";
      desc.textContent = snap.error || snap.statusMessage;
      statusBadge.className = "badge b-high";
      statusBadge.textContent = "ERROR";
      unloadBtn.hidden = true;
      loadBtn.disabled = false;
      loadBtn.textContent = "Retry Load";
    } else {
      title.textContent = "Simulated Demo Mode Active";
      if (snap.webgpu?.checked) {
        desc.textContent = snap.webgpu.supported
          ? `WebGPU detected (${snap.webgpu.adapterName}). Choose a local .litertlm file or Hugging Face token to enable live inference.`
          : snap.webgpu.reason;
      } else {
        desc.textContent = "Choose a local .litertlm file or Hugging Face token to enable live on-device inference.";
      }
      statusBadge.className = "badge b-info";
      statusBadge.textContent = "DEMO MODE";
      unloadBtn.hidden = true;
      loadBtn.disabled = false;
      loadBtn.textContent = "Load MedGemma 2 E4B";
    }
  }
}

function setupMedGemmaUI() {
  if (!window.MedGemmaEngine) return;
  window.MedGemmaEngine.subscribe(renderMedGemmaStatus);
  renderMedGemmaStatus(mgSnapshot());
}

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  if (modal.hidden) lastFocusedEl = document.activeElement;
  modal.hidden = false;
  syncBodyScrollLock();
  const focusTarget = modal.querySelector("button:not([hidden]):not([disabled]), input:not([hidden]), select:not([hidden]), textarea:not([hidden])");
  setTimeout(() => focusTarget?.focus?.(), 0);
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = true;
  if (id === "cameraModal") stopCameraStream();
  syncBodyScrollLock();
  lastFocusedEl?.focus?.();
}

function switchTab(tab) {
  state.activeTab = tab;
  saveState();
  document.querySelectorAll("[data-tab]").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    if (b.getAttribute("role") === "tab") b.setAttribute("aria-selected", String(active));
  });
  renderView();
  updateStaleIndicators();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function selectScenario(id) {
  state.activeId = id;
  streamLog = [];
  saveState();
  renderAll();
}

function renderTour() {
  const step = window.TOUR_STEPS[tourIndex];
  switchTab(step.tab);
  document.getElementById("tourBody").innerHTML = `
    <h3 style="margin:0 0 8px;color:#0f766e;">${step.title}</h3>
    <p style="margin:0;font-size:14px;line-height:1.55;">${step.body}</p>
  `;
  document.getElementById("tourStepLabel").textContent = `Step ${tourIndex + 1} of ${window.TOUR_STEPS.length}`;
  document.getElementById("tourPrevBtn").disabled = tourIndex === 0;
  document.getElementById("tourNextBtn").textContent = tourIndex === window.TOUR_STEPS.length - 1 ? "Finish Tour" : "Next Step →";
}

// ---------- Rendering ----------
function renderAll() {
  renderScenarioList();
  renderHeader();
  document.querySelectorAll("[data-tab]").forEach((b) => {
    const active = b.dataset.tab === state.activeTab;
    b.classList.toggle("active", active);
    if (b.getAttribute("role") === "tab") b.setAttribute("aria-selected", String(active));
  });
  renderView();
  updateStaleIndicators();
}

function renderScenarioButtonsMarkup() {
  return state.scenarios.map((sc) => `
    <button type="button" class="scenario-item ${sc.id === state.activeId ? "active" : ""}" data-sc="${esc(sc.id)}">
      <div class="sc-top">
        <span class="sc-name">${esc(sc.patient.full_name)}</span>
        <span class="badge ${esc(sc.badgeClass)}">${esc(sc.badge)}</span>
      </div>
      <div class="sc-desc">${esc(sc.shortLabel)}</div>
      <div class="sc-tags">${sc.tags.map((t) => `<span class="sc-tag">${esc(t)}</span>`).join("")}</div>
    </button>
  `).join("");
}

function renderScenarioList() {
  const markup = renderScenarioButtonsMarkup();
  const list = document.getElementById("scenarioList");
  if (list) {
    list.innerHTML = markup;
    list.querySelectorAll("[data-sc]").forEach((b) => b.addEventListener("click", () => selectScenario(b.dataset.sc)));
  }
  const mobList = document.getElementById("mobileScenarioList");
  if (mobList) {
    mobList.innerHTML = markup;
    mobList.querySelectorAll("[data-sc]").forEach((b) => b.addEventListener("click", () => {
      closeMobileDrawer();
      selectScenario(b.dataset.sc);
    }));
  }
}

function renderHeader() {
  const sc = activeScenario();
  const p = sc.patient;
  document.getElementById("patientHeader").innerHTML = `
    <h1>${esc(p.full_name)}</h1>
    <div class="patient-meta">
      <span>${p.age} yrs · ${esc(p.sex)}</span>
      <span>ID: ${esc(p.mrn)}</span>
      <span>Visit: <strong>${esc(sc.encounterDate)}</strong></span>
      ${p.allergies && p.allergies !== "None documented" ? `<span class="badge b-high">Allergy: ${esc(p.allergies)}</span>` : ""}
    </div>
  `;
}

function renderView() {
  const box = document.getElementById("viewContainer");
  const fab = document.getElementById("chatFab");
  if (fab) fab.hidden = state.activeTab === "chat";
  if (state.activeTab === "overview") { box.innerHTML = renderOverview(); bindOverview(); }
  else if (state.activeTab === "labs") { box.innerHTML = renderLabs(); bindLabs(); }
  else if (state.activeTab === "ecg") { box.innerHTML = renderEcg(); bindEcg(); }
  else if (state.activeTab === "imaging") { box.innerHTML = renderImaging(); bindImaging(); }
  else if (state.activeTab === "analysis") { box.innerHTML = renderAnalysis(); bindAnalysis(); }
  else if (state.activeTab === "chat") { box.innerHTML = renderChat(); bindChat(); }
  else if (state.activeTab === "timeline") { box.innerHTML = renderTimeline(); }
  updateStaleIndicators();
}

// ---------- Tab 1: Kiosk Vitals & Unified Patient Summary ----------
function buildOverviewFlagChips(sc) {
  const v = sc.vitals;
  const d = deriveVitals(v);
  const labs = sc.labs.map(classifyLab);
  const abnormalLabs = labs.filter((l) => !["normal", "unknown"].includes(l.flag));
  const ecgC = classifyEcg(sc.ecg);
  const chips = [];

  if (d.flags.bp === "critical") chips.push({ cls: "crit", tab: "overview", text: `Critical BP ${v.bp_systolic}/${v.bp_diastolic}` });
  else if (d.flags.bp === "high") chips.push({ cls: "warn", tab: "overview", text: `High BP ${v.bp_systolic}/${v.bp_diastolic}` });

  if (v.spo2 != null && v.spo2 < 95) {
    chips.push({ cls: v.spo2 < 90 ? "crit" : "warn", tab: "overview", text: `Low SpO₂ ${v.spo2}%` });
  }
  if (ecgC.status === "critical") {
    chips.push({ cls: "crit", tab: "ecg", text: `ECG: ${ecgC.flags.slice(0, 2).join(", ")}` });
  } else if (ecgC.status === "warning") {
    chips.push({ cls: "warn", tab: "ecg", text: `ECG: ${ecgC.flags.join(", ")}` });
  }

  const critLabs = abnormalLabs.filter((l) => l.flag.includes("critical") || l.name === "Troponin I" || l.name === "Potassium" || l.name === "eGFR");
  critLabs.slice(0, 3).forEach((l) => {
    chips.push({ cls: l.flag.includes("critical") ? "crit" : "warn", tab: "labs", text: `${l.name}: ${l.value} ${l.unit}` });
  });
  if (abnormalLabs.length > critLabs.length) {
    const rest = abnormalLabs.length - critLabs.length;
    chips.push({ cls: "warn", tab: "labs", text: `+${rest} more flagged lab${rest === 1 ? "" : "s"}` });
  }

  const flaggedScans = sc.scans.filter((s) => s.reportStatus === "high" || s.reportStatus === "warning");
  if (flaggedScans.length) {
    chips.push({
      cls: flaggedScans.some((s) => s.reportStatus === "high") ? "crit" : "warn",
      tab: "imaging",
      text: `${flaggedScans.length} scan report${flaggedScans.length === 1 ? "" : "s"} need review`,
    });
  }

  if (!chips.length) chips.push({ cls: "ok", tab: "analysis", text: "All baseline vitals & markers in range" });
  return { chips, hasUrgent: chips.some((c) => c.cls === "crit") };
}

function renderOverview() {
  const sc = activeScenario();
  const v = sc.vitals;
  const d = deriveVitals(v);
  const flaggedLabs = sc.labs.map(classifyLab).filter((l) => !["normal", "unknown"].includes(l.flag)).length;
  const ecgC = classifyEcg(sc.ecg);
  const { chips, hasUrgent } = buildOverviewFlagChips(sc);
  const hasAnalysis = Boolean(state.analyses?.[sc.id]);
  const stale = isAnalysisStale(sc);

  return `
    <div class="hero-banner">
      <div>
        <h2>${esc(sc.shortLabel)}</h2>
        <p>${esc(sc.chiefComplaint)}. Click any card or priority flag below to jump straight to that evidence.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-light" id="bannerTourBtn">Guided Tour</button>
        <button type="button" class="btn btn-primary" style="background:#0b1220;" id="bannerChatBtn">${hasAnalysis && !stale ? "View AI Summary" : "Ask AI Chat"}</button>
      </div>
    </div>

    <div class="flags-strip ${hasUrgent ? "urgent" : ""}">
      <div class="flags-strip-head">
        <strong>${hasUrgent ? "Priority Findings Requiring Attention" : "At-a-Glance Findings"}</strong>
        <button type="button" class="btn btn-outline btn-sm" data-jump="analysis">${hasAnalysis ? (stale ? "Refresh AI Summary →" : "Open AI Summary →") : "Run AI Synthesis →"}</button>
      </div>
      <div class="flag-chips">
        ${chips.map((c) => `<button type="button" class="flag-chip ${c.cls}" data-jump="${c.tab}">${esc(c.text)} →</button>`).join("")}
      </div>
    </div>

    <div class="kpi-grid">
      <button type="button" class="kpi kpi-btn" data-jump="timeline">
        <div class="kpi-top"><span class="kpi-lbl">Blood Pressure</span><span class="kpi-jump">Trends →</span></div>
        <div class="kpi-val">${v.bp_systolic ?? "—"} / ${v.bp_diastolic ?? "—"}</div>
        <div class="kpi-sub">${d.map ? `MAP ${d.map}` : ""} ${badge(d.flags.bp || "normal")}</div>
      </button>
      <button type="button" class="kpi kpi-btn" data-jump="ecg">
        <div class="kpi-top"><span class="kpi-lbl">Heart Rate</span><span class="kpi-jump">ECG →</span></div>
        <div class="kpi-val">${v.heart_rate ?? "—"} <small style="font-size:12px;">bpm</small></div>
        <div class="kpi-sub">${badge(d.flags.hr || "normal")}</div>
      </button>
      <button type="button" class="kpi kpi-btn" data-jump="timeline">
        <div class="kpi-top"><span class="kpi-lbl">Oxygen (SpO₂)</span><span class="kpi-jump">Trends →</span></div>
        <div class="kpi-val">${v.spo2 ?? "—"}<small style="font-size:12px;">%</small></div>
        <div class="kpi-sub">${badge(d.flags.spo2 || "normal", v.spo2 != null && v.spo2 >= 90 && v.spo2 < 95 ? "low" : null)}</div>
      </button>
      <button type="button" class="kpi kpi-btn" data-jump="timeline">
        <div class="kpi-top"><span class="kpi-lbl">BMI</span><span class="kpi-jump">Trends →</span></div>
        <div class="kpi-val">${d.bmi ?? "—"}</div>
        <div class="kpi-sub">${esc(d.bmiCat)} ${badge(d.flags.bmi || "normal")}</div>
      </button>
      <button type="button" class="kpi kpi-btn" data-jump="labs">
        <div class="kpi-top"><span class="kpi-lbl">Blood Report</span><span class="kpi-jump">Open →</span></div>
        <div class="kpi-val">${flaggedLabs} <small style="font-size:13px;color:var(--muted);">/ ${sc.labs.length}</small></div>
        <div class="kpi-sub">Flagged markers</div>
      </button>
      <button type="button" class="kpi kpi-btn" data-jump="ecg">
        <div class="kpi-top"><span class="kpi-lbl">ECG Status</span><span class="kpi-jump">Open →</span></div>
        <div class="kpi-val" style="font-size:16px;">${sc.ecg ? `${sc.ecg.hr} bpm` : "—"}</div>
        <div class="kpi-sub">${badge(ecgC.status)}</div>
      </button>
      <button type="button" class="kpi kpi-btn" data-jump="imaging">
        <div class="kpi-top"><span class="kpi-lbl">Radiology</span><span class="kpi-jump">Open →</span></div>
        <div class="kpi-val">${sc.scans.length}</div>
        <div class="kpi-sub">${esc(sc.scans.map((s) => s.modality).join(" · ") || "None")}</div>
      </button>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Kiosk Vital Parameters (Editable)</h2>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" id="snapVitalsBtn">Photo Vital Monitor</button>
          <span class="muted small">Simulated stream from health kiosk sensors</span>
        </div>
      </div>
      <form id="vitalsEditForm" class="form-grid">
        <label>BP Systolic (mmHg)<input type="number" name="bp_systolic" value="${v.bp_systolic ?? ""}" /></label>
        <label>BP Diastolic (mmHg)<input type="number" name="bp_diastolic" value="${v.bp_diastolic ?? ""}" /></label>
        <label>Heart Rate (bpm)<input type="number" name="heart_rate" value="${v.heart_rate ?? ""}" /></label>
        <label>SpO₂ (%)<input type="number" step="0.5" name="spo2" value="${v.spo2 ?? ""}" /></label>
        <label>Temp (°C)<input type="number" step="0.1" name="temperature_c" value="${v.temperature_c ?? ""}" /></label>
        <label>Resp Rate (/min)<input type="number" name="respiratory_rate" value="${v.respiratory_rate ?? ""}" /></label>
        <label>Weight (kg)<input type="number" step="0.1" name="weight_kg" value="${v.weight_kg ?? ""}" /></label>
        <label>Height (cm)<input type="number" step="0.5" name="height_cm" value="${v.height_cm ?? ""}" /></label>
        <div style="grid-column:1 / -1; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-top:4px;">
          <div class="muted small"><strong>History:</strong> ${esc(sc.patient.medical_history)}</div>
          <button class="btn btn-primary" type="submit">Update Kiosk Vitals</button>
        </div>
      </form>
      ${renderCapturedStrip(sc, "vitals_monitor")}
    </div>
  `;
}

function bindOverview() {
  document.getElementById("bannerTourBtn").addEventListener("click", () => { tourIndex = 0; renderTour(); openModal("tourModal"); });
  document.getElementById("bannerChatBtn").addEventListener("click", () => {
    const sc = activeScenario();
    if (state.analyses?.[sc.id] && !isAnalysisStale(sc)) switchTab("analysis");
    else switchTab("chat");
  });
  document.getElementById("snapVitalsBtn").addEventListener("click", () => openCameraModal("vitals_monitor"));
  document.querySelectorAll("[data-jump]").forEach((el) => {
    el.addEventListener("click", () => switchTab(el.dataset.jump));
  });
  bindCapturedThumbs();
  document.getElementById("vitalsEditForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const sc = activeScenario();
    const f = e.target;
    ["bp_systolic", "bp_diastolic", "heart_rate", "spo2", "temperature_c", "respiratory_rate", "weight_kg", "height_cm"].forEach((k) => {
      sc.vitals[k] = f[k].value === "" ? null : Number(f[k].value);
    });
    saveState();
    renderView();
    toast("Kiosk vitals updated.", "ok");
  });
}

// ---------- Tab 2: Blood Report ----------
function renderLabs() {
  const sc = activeScenario();
  const labs = sc.labs.map(classifyLab);
  const rows = labs.map((l, idx) => `
    <tr>
      <td>${esc(l.category)}</td>
      <td><strong>${esc(l.name)}</strong></td>
      <td>${esc(l.value)} ${esc(l.unit)}</td>
      <td class="muted">${l.low != null ? `${l.low} – ${l.high}` : "—"}</td>
      <td>${badge(l.flag)}</td>
      <td><button class="btn btn-danger btn-sm" data-rm-lab="${idx}">Remove</button></td>
    </tr>
  `).join("");
  const datalist = Object.keys(window.LAB_REFS).map((n) => `<option value="${esc(n)}">`).join("");

  return `
    <div class="split-2">
      <div class="card">
        <div class="card-head"><h3>Add Blood Marker</h3></div>
        <form id="labAddForm" class="form-grid">
          <label style="grid-column:1 / -1;">Parameter Name
            <input list="refList" name="name" required placeholder="e.g. Hemoglobin, TSH, HbA1c" />
            <datalist id="refList">${datalist}</datalist>
          </label>
          <label>Value<input type="number" step="any" name="value" required placeholder="12.4" /></label>
          <div style="display:flex;align-items:flex-end;">
            <button type="submit" class="btn btn-primary btn-full">+ Add Marker</button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>Smart Report Text Import</h3>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn btn-outline btn-sm" id="snapLabBtn">📷 Photo Report</button>
            <button type="button" class="btn btn-outline btn-sm" id="fillSampleBtn">Fill Sample</button>
          </div>
        </div>
        <form id="labPasteForm" style="display:flex;flex-direction:column;gap:8px;">
          <textarea id="labPasteText" rows="4" placeholder="Paste blood report text, e.g.&#10;Hemoglobin: 11.4 g/dL&#10;HbA1c: 6.8%"></textarea>
          <button type="submit" class="btn btn-primary">Extract &amp; Flag Values</button>
        </form>
        ${renderCapturedStrip(sc, "blood_report")}
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>Blood Report Parameters (${labs.length})</h2></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Category</th><th>Test</th><th>Value</th><th>Reference</th><th>Flag</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function bindLabs() {
  document.getElementById("labAddForm").addEventListener("submit", (e) => {
    e.preventDefault();
    activeScenario().labs.push({
      name: e.target.elements.name.value.trim(),
      value: Number(e.target.elements.value.value),
    });
    saveState();
    renderView();
    toast("Lab parameter added.", "ok");
  });
  document.getElementById("fillSampleBtn").addEventListener("click", () => {
    document.getElementById("labPasteText").value = window.SAMPLE_LAB_PASTE;
  });
  document.getElementById("snapLabBtn").addEventListener("click", () => openCameraModal("blood_report"));
  bindCapturedThumbs();
  document.getElementById("labPasteForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const extracted = parseLabText(document.getElementById("labPasteText").value);
    if (!extracted.length) return toast("No recognized numeric parameters found.", "err");
    const sc = activeScenario();
    const map = new Map(sc.labs.map((l) => [classifyLab(l).name.toLowerCase(), l]));
    extracted.forEach((l) => map.set(l.name.toLowerCase(), { name: l.name, value: l.value }));
    sc.labs = [...map.values()];
    saveState();
    renderView();
    toast(`Extracted & merged ${extracted.length} value(s).`, "ok");
  });
  document.querySelectorAll("[data-rm-lab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sc = activeScenario();
      const idx = Number(btn.dataset.rmLab);
      const removed = sc.labs.splice(idx, 1)[0];
      saveState();
      renderView();
      if (removed) {
        toast(`Removed ${removed.name}.`, "ok", {
          undoLabel: "Undo",
          onUndo: () => {
            sc.labs.splice(Math.min(idx, sc.labs.length), 0, removed);
            saveState();
            renderView();
          },
        });
      }
    });
  });
}

function parseLabText(raw) {
  const found = [];
  raw.split(/\r?\n/).forEach((line) => {
    const lower = line.toLowerCase();
    for (const [canon, info] of Object.entries(window.LAB_REFS)) {
      const names = [canon.toLowerCase(), ...info.aliases];
      for (const n of names) {
        const re = new RegExp(`(?:^|[\\s,;\\|])${n.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}\\s*[:=\\t-]?\\s*(\\d+(?:\\.\\d+)?)`);
        const m = lower.match(re);
        if (m) {
          found.push(classifyLab({ name: canon, value: Number(m[1]) }));
          return;
        }
      }
    }
  });
  return found;
}

// ---------- Tab 3: ECG ----------
function renderEcg() {
  const sc = activeScenario();
  const ecg = sc.ecg || {
    src: "./assets/demo-ecg-normal.png", rhythm: "Normal Sinus Rhythm",
    hr: 78, prMs: 160, qrsMs: 90, qtcMs: 410, stSegment: "Isoelectric", axis: "Normal", interpretation: "",
  };
  const c = classifyEcg(ecg);

  return `
    <div class="card">
      <div class="card-head">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <h2 style="margin:0;">12-Lead ECG Trace</h2>
          ${badge(c.status)}
          ${c.flags.map((f) => `<span class="badge b-warning">${esc(f)}</span>`).join("")}
        </div>
        <button class="btn btn-outline btn-sm" id="inspectEcgBtn">⤢ Inspect / Zoom Trace</button>
      </div>
      <div class="ecg-stage" id="ecgStageClick">
        <img src="${esc(ecg.src)}" alt="ECG waveform preview" />
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h3>ECG Measurements &amp; Report (Editable)</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="snapEcgBtn">📷 Capture ECG</button>
          <label class="btn btn-outline btn-sm" style="cursor:pointer;flex-direction:row;">
            ↑ Upload Image
            <input type="file" id="ecgUploadInput" accept="image/*" hidden />
          </label>
        </div>
      </div>
      <form id="ecgForm" class="form-grid">
        <label style="grid-column:span 2;">Rhythm Classification
          <input type="text" name="rhythm" value="${esc(ecg.rhythm)}" />
        </label>
        <label>Heart Rate (bpm)<input type="number" name="hr" value="${ecg.hr ?? ""}" /></label>
        <label>PR Interval (ms)<input type="number" name="prMs" value="${ecg.prMs ?? ""}" /></label>
        <label>QRS Duration (ms)<input type="number" name="qrsMs" value="${ecg.qrsMs ?? ""}" /></label>
        <label>QTc Interval (ms)<input type="number" name="qtcMs" value="${ecg.qtcMs ?? ""}" /></label>
        <label>ST Segment / T-Wave<input type="text" name="stSegment" value="${esc(ecg.stSegment || "")}" /></label>
        <label>Electrical Axis<input type="text" name="axis" value="${esc(ecg.axis || "")}" /></label>
        <label style="grid-column:1 / -1;">ECG Report / Automated Interpretation
          <textarea name="interpretation" rows="3">${esc(ecg.interpretation || "")}</textarea>
        </label>
        <div style="grid-column:1 / -1;display:flex;justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">Save ECG Data</button>
        </div>
      </form>
    </div>
  `;
}

function bindEcg() {
  const openEcgViewer = () => {
    const ecg = activeScenario().ecg;
    if (!ecg) return;
    activeViewerRoi = null;
    document.getElementById("viewerTitle").textContent = "12-Lead ECG Preview";
    document.getElementById("viewerSubtitle").textContent = `${ecg.rhythm} · HR ${ecg.hr} bpm · QTc ${ecg.qtcMs} ms`;
    document.getElementById("viewerImg").src = ecg.src;
    document.getElementById("viewerNote").innerHTML = `<strong>Interpretation:</strong><br/>${esc(ecg.interpretation || "")}`;
    document.getElementById("vBright").value = 100;
    document.getElementById("vContrast").value = 100;
    document.getElementById("vZoom").value = 100;
    document.getElementById("vInvert").checked = false;
    document.getElementById("vAnnot").checked = false;
    applyViewer();
    openModal("viewerModal");
  };
  document.getElementById("inspectEcgBtn").addEventListener("click", openEcgViewer);
  document.getElementById("ecgStageClick").addEventListener("click", openEcgViewer);
  document.getElementById("snapEcgBtn").addEventListener("click", () => openCameraModal("ecg"));

  document.getElementById("ecgUploadInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      ensureEcg(activeScenario()).src = reader.result;
      saveState();
      renderView();
      toast("ECG image loaded locally.", "ok");
    };
    reader.readAsDataURL(file);
  });

  document.getElementById("ecgForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const ecg = ensureEcg(activeScenario());
    ecg.rhythm = f.rhythm.value.trim();
    ecg.hr = Number(f.hr.value);
    ecg.prMs = Number(f.prMs.value);
    ecg.qrsMs = Number(f.qrsMs.value);
    ecg.qtcMs = Number(f.qtcMs.value);
    ecg.stSegment = f.stSegment.value.trim();
    ecg.axis = f.axis.value.trim();
    ecg.interpretation = f.interpretation.value.trim();
    saveState();
    renderView();
    toast("ECG report updated.", "ok");
  });
}

// ---------- Tab 4: Radiology Images + Reports ----------
function renderImaging() {
  const sc = activeScenario();
  const cards = sc.scans.map((img, idx) => `
    <div class="scan-card">
      <div class="scan-thumb-wrap" data-open-scan="${esc(img.id)}">
        <img class="scan-thumb" src="${esc(img.src)}" alt="${esc(img.bodyRegion)}" />
        <span class="scan-mod-tag">${esc(img.modality)}</span>
        <span class="modal-badge">${esc((img.reportStatus || "info").toUpperCase())}</span>
      </div>
      <div class="scan-body">
        <strong>${esc(img.bodyRegion)}</strong>
        <div class="report-box">
          <strong class="lbl">Radiology Report · Findings</strong>
          <textarea rows="2" data-rep-findings="${idx}" placeholder="Paste or edit scan findings…">${esc(img.reportFindings || img.note || "")}</textarea>
          <strong class="lbl">Impression</strong>
          <textarea rows="2" data-rep-impression="${idx}" placeholder="Paste or edit radiologist impression…">${esc(img.reportImpression || "")}</textarea>
        </div>
        <div class="scan-foot">
          <button class="btn btn-outline btn-sm" data-open-scan="${esc(img.id)}">Inspect Image</button>
          <button class="btn btn-danger btn-sm" data-del-scan="${esc(img.id)}">Remove</button>
        </div>
      </div>
    </div>
  `).join("");

  return `
    <div class="card">
      <div class="card-head">
        <h2>Add Radiology Study &amp; Report (X-Ray, US, CT, MRI)</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary btn-sm" id="snapRadImgBtn">📷 Snap Scan</button>
          <button type="button" class="btn btn-outline btn-sm" id="snapRadRepBtn">📷 Snap Report</button>
        </div>
      </div>
      <form id="scanUploadForm" class="form-grid">
        <label>Modality
          <select name="modality"><option>X-ray</option><option>Ultrasound</option><option>CT</option><option>MRI</option></select>
        </label>
        <label>Body Region
          <input type="text" name="bodyRegion" required placeholder="e.g. Chest PA, Brain FLAIR" value="Chest PA" />
        </label>
        <label>Report Status
          <select name="reportStatus"><option value="normal">Normal</option><option value="warning">Warning / Follow-up</option><option value="high">Abnormal / Urgent</option></select>
        </label>
        <label>Scan Image (PNG / JPG)
          <input type="file" name="file" accept="image/*" required />
        </label>
        <label style="grid-column:1 / -1;">Radiology Report — Findings
          <textarea name="reportFindings" rows="2" placeholder="Paste written findings from radiology report…"></textarea>
        </label>
        <label style="grid-column:1 / -1;">Radiology Report — Impression
          <textarea name="reportImpression" rows="2" placeholder="Paste radiologist impression / conclusion…"></textarea>
        </label>
        <div style="grid-column:1 / -1; display:flex; justify-content:flex-end;">
          <button class="btn btn-primary" type="submit">Add Study &amp; Report</button>
        </div>
      </form>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Attached Radiology Studies &amp; Reports (${sc.scans.length})</h2>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="autosave-pill" id="radAutosavePill">Saved</span>
          <span class="muted small">Edits auto-save as you type</span>
        </div>
      </div>
      <div class="scan-grid">${cards}</div>
    </div>
  `;
}

function bindImaging() {
  let saveTimer = null;
  const flashSaved = () => {
    const pill = document.getElementById("radAutosavePill");
    if (!pill) return;
    pill.classList.add("show");
    clearTimeout(flashSaved._t);
    flashSaved._t = setTimeout(() => pill.classList.remove("show"), 1600);
  };
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveState();
      updateStaleIndicators();
      flashSaved();
    }, 350);
  };

  document.getElementById("snapRadImgBtn").addEventListener("click", () => openCameraModal("radiology_image"));
  document.getElementById("snapRadRepBtn").addEventListener("click", () => openCameraModal("radiology_report"));
  document.getElementById("scanUploadForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const file = f.file.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      activeScenario().scans.push({
        id: `sc-${Date.now()}`,
        modality: f.modality.value,
        bodyRegion: f.bodyRegion.value.trim(),
        reportStatus: f.reportStatus.value,
        reportFindings: f.reportFindings.value.trim() || "User-uploaded study for local review.",
        reportImpression: f.reportImpression.value.trim(),
        src: reader.result,
        roi: null,
      });
      saveState();
      renderView();
      toast("Radiology study & report added.", "ok");
    };
    reader.readAsDataURL(file);
  });

  document.querySelectorAll("[data-rep-findings]").forEach((ta) => {
    ta.addEventListener("input", () => {
      activeScenario().scans[Number(ta.dataset.repFindings)].reportFindings = ta.value;
      scheduleSave();
    });
  });
  document.querySelectorAll("[data-rep-impression]").forEach((ta) => {
    ta.addEventListener("input", () => {
      activeScenario().scans[Number(ta.dataset.repImpression)].reportImpression = ta.value;
      scheduleSave();
    });
  });

  document.querySelectorAll("[data-open-scan]").forEach((el) => {
    el.addEventListener("click", () => openViewer(el.dataset.openScan));
  });
  document.querySelectorAll("[data-del-scan]").forEach((el) => {
    el.addEventListener("click", () => {
      const sc = activeScenario();
      const idx = sc.scans.findIndex((s) => s.id === el.dataset.delScan);
      if (idx === -1) return;
      const removed = sc.scans.splice(idx, 1)[0];
      saveState();
      renderView();
      toast(`Removed ${removed.modality} (${removed.bodyRegion}).`, "ok", {
        undoLabel: "Undo",
        onUndo: () => {
          sc.scans.splice(Math.min(idx, sc.scans.length), 0, removed);
          saveState();
          renderView();
        },
      });
    });
  });
}

let activeViewerRoi = null;
function openViewer(scanId) {
  const scan = activeScenario().scans.find((s) => s.id === scanId);
  if (!scan) return;
  activeViewerRoi = scan.roi || null;
  document.getElementById("viewerTitle").textContent = `${scan.modality} — ${scan.bodyRegion}`;
  document.getElementById("viewerSubtitle").textContent = "Simulated radiology preview + associated report";
  document.getElementById("viewerImg").src = scan.src;
  document.getElementById("viewerNote").innerHTML = `
    <strong>Findings:</strong><br/>${esc(scan.reportFindings || "—")}<br/><br/>
    <strong>Impression:</strong><br/>${esc(scan.reportImpression || "—")}
  `;
  document.getElementById("vBright").value = 100;
  document.getElementById("vContrast").value = 100;
  document.getElementById("vZoom").value = 100;
  document.getElementById("vInvert").checked = false;
  document.getElementById("vAnnot").checked = Boolean(activeViewerRoi);
  applyViewer();
  openModal("viewerModal");
}

function applyViewer() {
  const b = document.getElementById("vBright").value;
  const c = document.getElementById("vContrast").value;
  const z = document.getElementById("vZoom").value;
  const inv = document.getElementById("vInvert").checked ? 100 : 0;
  const annot = document.getElementById("vAnnot").checked;
  document.getElementById("vBrightLbl").textContent = `${b}%`;
  document.getElementById("vContrastLbl").textContent = `${c}%`;
  document.getElementById("vZoomLbl").textContent = `${z}%`;
  const img = document.getElementById("viewerImg");
  const wrap = document.getElementById("viewerImgWrap");
  img.style.filter = `brightness(${b}%) contrast(${c}%) invert(${inv}%)`;
  if (wrap) {
    wrap.style.transform = `scale(${z / 100})`;
    wrap.style.margin = z > 100 ? `${Math.round((z - 100) * 1.4)}px ${Math.round((z - 100) * 1.8)}px` : "0";
  } else {
    img.style.transform = `scale(${z / 100})`;
  }
  const roi = document.getElementById("viewerOverlay");
  if (annot && activeViewerRoi) {
    roi.hidden = false;
    roi.style.left = activeViewerRoi.left;
    roi.style.top = activeViewerRoi.top;
    roi.style.width = activeViewerRoi.width;
    roi.style.height = activeViewerRoi.height;
  } else {
    roi.hidden = true;
  }
}

// ---------- Tab 5: AyuYukti Cross-Modal AI Synthesis ----------
function buildDemoAnalysis(sc) {
  const v = sc.vitals;
  const d = deriveVitals(v);
  const labs = sc.labs.map(classifyLab);
  const map = Object.fromEntries(labs.map((l) => [l.name, l]));
  const abnormal = labs.filter((l) => !["normal", "unknown"].includes(l.flag));
  const ecgC = classifyEcg(sc.ecg);
  const redFlags = [];
  const findings = [];
  const conditions = [];
  const steps = [];
  let score = 0;

  if (d.flags.bp === "critical") {
    score += 4;
    redFlags.push(`Critical kiosk BP (${v.bp_systolic}/${v.bp_diastolic} mmHg) — urgent hypertensive assessment required.`);
  } else if (d.flags.bp === "high") {
    score += 2;
    conditions.push({ name: "Elevated / Uncontrolled Hypertension", level: "High", rationale: `Kiosk BP ${v.bp_systolic}/${v.bp_diastolic} mmHg (MAP ${d.map}).` });
  }
  if (v.spo2 != null && v.spo2 < 95) {
    score += 2;
    redFlags.push(`Reduced oxygen saturation (SpO₂ ${v.spo2}%) — correlate with chest imaging & exam.`);
  }
  if (ecgC.status === "critical") {
    score += 4;
    redFlags.push(`ECG alert (${ecgC.flags.join(", ")}): ${sc.ecg.stSegment || sc.ecg.rhythm} — urgent cardiology review advised.`);
  }
  if (map["Troponin I"]?.value > 0.04) {
    score += 3;
    redFlags.push(`Troponin I elevated (${map["Troponin I"].value} ng/mL) paired with ECG findings — rule out acute demand ischemia / ACS.`);
  }
  if (map["Potassium"]?.value > 5.1) {
    score += 2;
    redFlags.push(`Hyperkalemia (K+ ${map["Potassium"].value} mEq/L) with reduced eGFR — monitor ECG & renal function closely.`);
  }

  abnormal.forEach((l) => {
    const sev = l.flag.includes("critical") ? "critical" : l.flag === "high" ? "high" : "warning";
    findings.push({ area: l.category, text: `${l.name}: ${l.value} ${l.unit} (${l.flag.replace("_", " ")})`, ref: l.low != null ? `ref ${l.low}–${l.high}` : "", sev });
  });

  if (sc.ecg) {
    findings.push({
      area: "ECG",
      text: `${sc.ecg.rhythm} · HR ${sc.ecg.hr} bpm · QTc ${sc.ecg.qtcMs} ms`,
      ref: sc.ecg.stSegment || "",
      sev: ecgC.status === "critical" ? "critical" : ecgC.status === "warning" ? "warning" : "normal",
    });
  }

  if (map["HbA1c"]?.value >= 6.5) {
    score += 1;
    conditions.push({ name: "Type 2 Diabetes / Hyperglycemia Pattern", level: "High", rationale: `HbA1c ${map["HbA1c"].value}% & Fasting Glucose ${map["Fasting Glucose"]?.value ?? "—"} mg/dL.` });
    steps.push("Confirm glycemic control with repeat HbA1c and cardiometabolic risk counseling.");
  }
  if (map["LDL"]?.value >= 130) {
    conditions.push({ name: "Atherogenic Dyslipidemia", level: "Moderate", rationale: `LDL ${map["LDL"].value} mg/dL${map["Triglycerides"] ? `, TG ${map["Triglycerides"].value} mg/dL` : ""}.` });
    steps.push("Evaluate 10-year cardiovascular risk and optimize lipid-lowering plan.");
  }
  if (map["WBC"]?.value > 11 || map["CRP"]?.value > 5) {
    score += 1;
    conditions.push({ name: "Possible Lower Respiratory Tract Infection", level: "Moderate", rationale: `Cross-modal match: WBC ${map["WBC"]?.value ?? "—"} & CRP ${map["CRP"]?.value ?? "—"} mg/L + SpO₂ ${v.spo2}% + Chest X-ray report opacity.` });
    steps.push("Clinician correlation for early pneumonia, antimicrobial selection (check allergies!), and follow-up imaging.");
  }
  if (map["ALT (SGPT)"]?.value > 56) {
    conditions.push({ name: "Metabolic-Associated Steatotic Liver Disease (MASLD)", level: "Moderate", rationale: `ALT ${map["ALT (SGPT)"].value} U/L correlates directly with abdominal ultrasound report (hepatic steatosis).` });
  }
  if (map["TSH"]?.value > 4.0) {
    score += 1;
    conditions.push({ name: "Primary Hypothyroidism / Autoimmune Thyroiditis", level: "High", rationale: `TSH ${map["TSH"].value} mIU/L + low Free T4 (${map["Free T4"]?.value ?? "—"}) + heterogeneous thyroid ultrasound report.` });
    steps.push("Consider anti-TPO antibody test and clinician review for thyroid hormone replacement.");
  }
  if (map["Hemoglobin"]?.value < 12.0) {
    score += 1;
    conditions.push({ name: "Iron-Deficiency / Nutritional Anemia", level: "High", rationale: `Hemoglobin ${map["Hemoglobin"].value} g/dL${map["Ferritin"] ? `, Ferritin ${map["Ferritin"].value} ng/mL` : ""}.` });
    steps.push("Evaluate iron repletion, Vitamin B12/folate, and underlying cause of anemia.");
  }
  if (map["eGFR"]?.value < 60) {
    score += 2;
    conditions.push({ name: "Acute-on-Chronic Renal Decline (CKD Progression)", level: "High", rationale: `Creatinine ${map["Creatinine"]?.value} mg/dL, eGFR ${map["eGFR"].value} mL/min (falling trend).` });
    steps.push("Urgent nephrology review of renal decline, potassium, and blood pressure medications.");
  }
  if (map["Vitamin D"]?.value < 30) {
    conditions.push({ name: "Vitamin D Insufficiency", level: "Moderate", rationale: `25-OH Vitamin D ${map["Vitamin D"].value} ng/mL.` });
  }
  if (!steps.length) steps.push("Review summary with attending clinician and schedule appropriate follow-up.");

  const overallRisk = score >= 5 ? "Urgent" : score >= 3 ? "Elevated" : score >= 1 ? "Moderate" : "Low";
  const imgObs = sc.scans.map((s) => ({
    modality: s.modality,
    region: s.bodyRegion,
    text: s.reportImpression || s.reportFindings || "Attached for clinician correlation.",
  }));

  return {
    generatedAt: new Date().toLocaleString(),
    overallRisk,
    summary: `AyuYukti (simulated MedGemma synthesis) for ${sc.patient.full_name} (${sc.patient.age}y ${sc.patient.sex}): integrated kiosk vitals, ${labs.length} blood markers (${abnormal.length} flagged), 12-lead ECG (${ecgC.status.toUpperCase()}), ${sc.scans.length} radiology scan(s) with written reports, and ${sc.history.length} longitudinal visit(s). Estimated triage priority: ${overallRisk}.`,
    redFlags,
    conditions,
    findings,
    imagingObs: imgObs,
    steps,
  };
}

function renderAnalysis() {
  const sc = activeScenario();
  const anl = state.analyses[sc.id];
  const snap = mgSnapshot();
  const isLive = snap.isReady;

  let streamHtml = "";
  if (isStreaming || streamLog.length) {
    streamHtml = `<div class="stream-panel">
      ${streamLog.map((item) => `
        <div class="stream-step ${item.done ? "done" : "active"}">
          ${item.done ? "✓" : `<span class="spinner"></span>`} <span>${esc(item.text)}</span>
        </div>
      `).join("")}
      ${isStreaming && isLive ? `
        <div style="display:flex;justify-content:flex-end;margin-top:8px;">
          <button type="button" class="btn btn-danger btn-sm" id="stopAnalysisBtn">■ Stop Generation</button>
        </div>
        ${liveThoughtText ? `<div class="live-stream-box" id="liveThoughtStream" style="color:#fde68a;">${esc(liveThoughtText)}</div>` : ""}
        <div class="live-stream-box" id="liveSynthesisStream">${esc(liveStreamText || "Waiting for first token…")}</div>
      ` : ""}
    </div>`;
  }

  let bodyHtml = `<div class="card" style="text-align:center;padding:34px;">
    <div style="margin-bottom:8px;">
      <span class="badge ${isLive ? "b-live" : "b-info"}">${isLive ? "LIVE MEDGEMMA 2 E4B (WEBGPU)" : "SIMULATED MEDGEMMA DEMO"}</span>
    </div>
    <h3 style="margin:0 0 6px;">Ready for AyuYukti Cross-Modal Synthesis</h3>
    <p class="muted" style="max-width:580px;margin:0 auto 14px;">Synthesizes <strong>kiosk vitals</strong>, <strong>${sc.labs.length} blood markers</strong>, <strong>12-lead ECG</strong>, <strong>${sc.scans.length} radiology image(s) &amp; written reports</strong>, and <strong>${sc.history.length} prior visit(s)</strong>${isLive ? ` directly on-device via <strong>MedGemma 2 E4B</strong>${snap.includeImages ? " (including attached scan/ECG images)" : ""}.` : " (simulated mode — load MedGemma 2 E4B for live WebGPU reasoning)."}</p>
    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
      <button class="btn btn-primary" id="runSimBtn">✦ ${isLive ? "Run Live MedGemma Synthesis" : "Run AyuYukti AI Synthesis"}</button>
      ${!isLive ? `<button class="btn btn-outline" id="openModelFromAnlBtn">⚙ Load Live MedGemma</button>` : ""}
    </div>
  </div>`;

  if (anl && !isStreaming) {
    const anlIsLive = anl.mode === "medgemma-webgpu";
    const benchStr = anl.benchmark?.decodeTokPerSec ? ` · ${anl.benchmark.decodeTokPerSec} tok/s` : "";
    const stale = isAnalysisStale(sc);
    bodyHtml = `
      ${stale ? `
        <div class="stale-banner">
          <span><strong>Patient data changed</strong> since this summary was generated. Re-run synthesis to include the latest edits.</span>
          <button type="button" class="btn btn-primary btn-sm" id="rerunStaleBtn">Refresh Synthesis</button>
        </div>
      ` : ""}
      <div class="card">
        <div class="card-head">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <h2 style="margin:0;">AyuYukti Integrated Assessment</h2>
            ${badge(anl.overallRisk)}
            <span class="badge ${anlIsLive ? "b-live" : "b-info"}">${esc(anl.modelLabel || (anlIsLive ? "MedGemma 2 E4B (WebGPU)" : "Simulated MedGemma"))}</span>
          </div>
          <span class="muted small">${esc(anl.generatedAt)}${esc(benchStr)}${anl.usedImages ? " · Vision" : ""}</span>
        </div>

        ${anl.redFlags.length ? `
          <div class="alert-red">
            <strong>Red Flags Highlighted for Priority Review:</strong>
            <ul style="margin:6px 0 0;padding-left:18px;">${anl.redFlags.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>
          </div>
        ` : ""}

        ${anl.thought ? `
          <details class="thought-details">
            <summary>Show MedGemma Reasoning Trace</summary>
            <pre>${esc(anl.thought)}</pre>
          </details>
        ` : ""}

        <p style="font-size:14px;">${anl.isNarrative ? formatChatText(anl.summary) : esc(anl.summary)}</p>

        <div class="split-2">
          <div>
            <h3>Synthesized Conditions (For Clinician Review)</h3>
            ${anl.conditions.map((c) => `
              <div class="finding ${c.level === "High" ? "high" : "warning"}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <strong>${esc(c.name)}</strong>
                  <span class="badge ${c.level === "High" ? "b-high" : "b-moderate"}">${esc(c.level)}</span>
                </div>
                <div class="muted small" style="margin-top:3px;">${esc(c.rationale)}</div>
              </div>
            `).join("")}
          </div>
          <div>
            <h3>Flagged Blood &amp; ECG Evidence</h3>
            ${anl.findings.map((f) => `
              <div class="finding ${esc(f.sev)}">
                <strong>${esc(f.area)}:</strong> ${esc(f.text)}
                <div class="muted small">${esc(f.ref)}</div>
              </div>
            `).join("") || `<p class="muted">All parameters within reference ranges.</p>`}
          </div>
        </div>

        <h3 style="margin-top:16px;">Radiology Image &amp; Report Correlation</h3>
        <ul>${anl.imagingObs.map((o) => `<li><strong>${esc(o.modality)} (${esc(o.region)}):</strong> ${esc(o.text)}</li>`).join("")}</ul>

        <h3>Suggested Next Steps</h3>
        <ul>${anl.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>

        ${anl.rawText ? `
          <details class="thought-details" style="margin-top:12px;">
            <summary>View Raw MedGemma Output</summary>
            <pre>${esc(anl.rawText)}</pre>
          </details>
        ` : ""}

        <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" id="runSimBtn">Re-run ${isLive ? "with Live MedGemma" : "Synthesis"}</button>
          <button type="button" class="btn btn-outline btn-sm" id="openModelFromAnlBtn">${isLive ? "Manage MedGemma" : "Load Live MedGemma"}</button>
          <button type="button" class="btn btn-primary btn-sm" id="openExportFromAnl">Export AyuYukti Report</button>
        </div>
      </div>
    `;
  }

  return `${streamHtml}${bodyHtml}`;
}

function bindAnalysis() {
  document.getElementById("runSimBtn")?.addEventListener("click", runSimulatedAnalysis);
  document.getElementById("rerunStaleBtn")?.addEventListener("click", runSimulatedAnalysis);
  document.getElementById("openExportFromAnl")?.addEventListener("click", () => openModal("exportModal"));
  document.getElementById("openModelFromAnlBtn")?.addEventListener("click", () => openModelModal());
  document.getElementById("stopAnalysisBtn")?.addEventListener("click", () => {
    window.MedGemmaEngine?.cancelGeneration();
    toast("Stopped MedGemma generation.", "ok");
  });
}

async function runSimulatedAnalysis() {
  if (isStreaming) return;
  const sc = activeScenario();
  const snap = mgSnapshot();
  isStreaming = true;
  liveStreamText = "";
  liveThoughtText = "";

  if (snap.isReady && window.MedGemmaEngine) {
    streamLog = [
      { text: `[1/2] Preparing ${sc.patient.full_name}'s vitals, ${sc.labs.length} labs, ECG & ${sc.scans.length} radiology study(ies)${snap.includeImages ? " + images" : ""}…`, done: true },
      { text: `[2/2] Running live MedGemma 2 E4B inference on WebGPU…`, done: false },
    ];
    renderView();
    try {
      const result = await window.MedGemmaEngine.runSynthesis(sc, {
        helpers: { deriveVitals, classifyLab, classifyEcg, buildDemoAnalysis },
        includeImages: snap.includeImages,
        onStatus: (msg) => {
          streamLog[1].text = `[2/2] ${msg}`;
          renderView();
        },
        onThought: (fullThought) => {
          liveThoughtText = fullThought;
          const el = document.getElementById("liveThoughtStream");
          if (el) {
            el.textContent = liveThoughtText;
            el.scrollTop = el.scrollHeight;
          } else {
            renderView();
          }
        },
        onText: (fullText) => {
          liveStreamText = fullText;
          const el = document.getElementById("liveSynthesisStream");
          if (el) {
            el.textContent = liveStreamText;
            el.scrollTop = el.scrollHeight;
          }
        },
      });
      streamLog[1].done = true;
      state.analyses[sc.id] = { ...result, fingerprint: computeScenarioFingerprint(sc) };
      toast("Live MedGemma 2 E4B synthesis complete!", "ok");
    } catch (err) {
      streamLog[1].done = true;
      toast(`MedGemma synthesis failed (${err?.message || err}) — showing simulated fallback.`, "err");
      state.analyses[sc.id] = {
        ...buildDemoAnalysis(sc),
        mode: "simulated",
        modelLabel: "Simulated MedGemma (Fallback)",
        fingerprint: computeScenarioFingerprint(sc),
      };
    } finally {
      isStreaming = false;
      liveStreamText = "";
      liveThoughtText = "";
      saveState();
      renderView();
    }
    return;
  }

  const phases = [
    `[1/6] Ingesting kiosk vitals (BP ${sc.vitals.bp_systolic}/${sc.vitals.bp_diastolic}, SpO₂ ${sc.vitals.spo2}%, HR ${sc.vitals.heart_rate})…`,
    `[2/6] Checking ${sc.labs.length} blood report parameters against reference ranges…`,
    `[3/6] Analyzing 12-lead ECG trace & intervals (${sc.ecg?.rhythm || "N/A"})…`,
    `[4/6] Reading ${sc.scans.length} radiology scan(s) & written reports (${sc.scans.map((s) => s.modality).join(", ")})…`,
    `[5/6] Correlating trends across ${sc.history.length} prior visit(s)…`,
    `[6/6] Completing AyuYukti cross-modal synthesis (simulated MedGemma)…`,
  ];
  streamLog = [];
  renderView();
  for (let i = 0; i < phases.length; i++) {
    streamLog.push({ text: phases[i], done: false });
    renderView();
    await new Promise((r) => setTimeout(r, 340));
    streamLog[i].done = true;
  }
  state.analyses[sc.id] = {
    ...buildDemoAnalysis(sc),
    mode: "simulated",
    modelLabel: "Simulated MedGemma",
    fingerprint: computeScenarioFingerprint(sc),
  };
  isStreaming = false;
  saveState();
  renderView();
  toast("AyuYukti synthesis complete.", "ok");
}

// ---------- Tab 6: Timeline SVG Charts ----------
function svgLine(title, pts, unit, refLow, refHigh, color = "#0f766e") {
  if (!pts.length) return "";
  const W = 380, H = 165, pL = 28, pR = 58, pT = 18, pB = 30;
  const vals = pts.map((p) => p.val);
  if (refHigh != null) vals.push(refHigh);
  if (refLow != null) vals.push(refLow);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.16;
  lo -= pad; hi += pad;
  const x = (i) => pts.length === 1 ? (W - pL - pR) / 2 + pL : pL + (i / (pts.length - 1)) * (W - pL - pR);
  const y = (v) => pT + (1 - (v - lo) / (hi - lo)) * (H - pT - pB);
  const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.val).toFixed(1)}`).join(" ");

  let band = "";
  if (refLow != null && refHigh != null) {
    const yTop = y(refHigh);
    const yBot = y(refLow);
    band = `<rect x="${pL}" y="${yTop.toFixed(1)}" width="${W - pL - pR}" height="${Math.max(0, yBot - yTop).toFixed(1)}" fill="rgba(22, 163, 74, 0.08)" />`;
  }
  const hiLine = refHigh != null ? `<line x1="${pL}" y1="${y(refHigh).toFixed(1)}" x2="${W - pR}" y2="${y(refHigh).toFixed(1)}" stroke="#dc2626" stroke-dasharray="4 3" stroke-width="1"/><text x="${W - pR + 4}" y="${(y(refHigh) + 3).toFixed(1)}" text-anchor="start" font-size="9" font-weight="600" fill="#dc2626">High ${refHigh}</text>` : "";
  const loLine = refLow != null ? `<line x1="${pL}" y1="${y(refLow).toFixed(1)}" x2="${W - pR}" y2="${y(refLow).toFixed(1)}" stroke="#d97706" stroke-dasharray="4 3" stroke-width="1"/><text x="${W - pR + 4}" y="${(y(refLow) + 3).toFixed(1)}" text-anchor="start" font-size="9" font-weight="600" fill="#b45309">Low ${refLow}</text>` : "";
  const dots = pts.map((p, i) => {
    const outOfRange = (refHigh != null && p.val > refHigh) || (refLow != null && p.val < refLow);
    const dotFill = outOfRange ? "#dc2626" : color;
    return `
      <circle class="chart-pt" cx="${x(i).toFixed(1)}" cy="${y(p.val).toFixed(1)}" r="4.5" fill="${dotFill}" stroke="#fff" stroke-width="1.5">
        <title>${esc(title)}: ${p.val} ${esc(unit)} on ${esc(p.date)}</title>
      </circle>
      <text x="${x(i).toFixed(1)}" y="${y(p.val) - 8}" text-anchor="middle" font-size="10" font-weight="700" fill="${outOfRange ? "#991b1b" : "#0f172a"}">${p.val}</text>
      <text x="${x(i).toFixed(1)}" y="${H - 9}" text-anchor="middle" font-size="9.5" fill="#64748b">${esc(p.date.slice(5))}</text>
    `;
  }).join("");
  const rangeTxt = refLow != null && refHigh != null ? `Ref ${refLow}–${refHigh}` : refHigh != null ? `≤ ${refHigh}` : refLow != null ? `≥ ${refLow}` : "";
  return `<div class="card chart-card">
    <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-bottom:4px;">
      <strong style="font-size:13px;">${esc(title)}</strong>
      <span class="muted small">${esc(unit)}${rangeTxt ? ` · ${esc(rangeTxt)}` : ""}</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)} trend chart">
      ${band}
      <line x1="${pL}" y1="${pT}" x2="${pL}" y2="${H - pB}" stroke="#cbd5e1"/>
      <line x1="${pL}" y1="${H - pB}" x2="${W - pR}" y2="${H - pB}" stroke="#cbd5e1"/>
      ${hiLine}${loLine}<path d="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>${dots}
    </svg>
  </div>`;
}

function buildLiveMergedHistory(sc) {
  const h = clone(sc.history || []);
  const d = deriveVitals(sc.vitals || {});
  const labMap = Object.fromEntries((sc.labs || []).map((l) => {
    const c = classifyLab(l);
    return [c.name, c.value];
  }));
  let currentRow = h.find((x) => x.date === sc.encounterDate);
  if (!currentRow) {
    currentRow = { date: sc.encounterDate, complaint: sc.chiefComplaint || "Current visit" };
    h.push(currentRow);
  }
  if (sc.vitals?.bp_systolic != null) currentRow.bp_sys = sc.vitals.bp_systolic;
  if (sc.vitals?.bp_diastolic != null) currentRow.bp_dia = sc.vitals.bp_diastolic;
  if (sc.vitals?.spo2 != null) currentRow.spo2 = sc.vitals.spo2;
  if (sc.vitals?.heart_rate != null) currentRow.hr = sc.vitals.heart_rate;
  if (d.bmi != null) currentRow.bmi = d.bmi;
  Object.keys(labMap).forEach((k) => {
    if (currentRow[k] != null || h.some((r) => r[k] != null)) {
      currentRow[k] = labMap[k];
    }
  });
  return h;
}

function renderTimeline() {
  const sc = activeScenario();
  const h = buildLiveMergedHistory(sc);
  const rows = [...h].reverse().map((x) => `
    <tr>
      <td><strong>${esc(x.date)}</strong>${x.date === sc.encounterDate ? ` <span class="badge b-info" style="font-size:9px;">Current</span>` : ""}</td>
      <td>${esc(x.complaint)}</td>
      <td>${x.bp_sys ?? "—"}/${x.bp_dia ?? "—"}</td>
      <td>${x.spo2 ?? "—"}%</td>
      <td>${x.bmi ?? "—"}</td>
    </tr>
  `).join("");

  const charts = [
    svgLine("Systolic BP", h.filter((x) => x.bp_sys != null).map((x) => ({ date: x.date, val: x.bp_sys })), "mmHg", 90, 140, "#dc2626"),
    svgLine("SpO₂", h.filter((x) => x.spo2 != null).map((x) => ({ date: x.date, val: x.spo2 })), "%", 95, null, "#0284c7"),
  ];
  ["HbA1c", "LDL", "Fasting Glucose", "Hemoglobin", "CRP", "ALT (SGPT)", "TSH", "Ferritin", "Creatinine", "eGFR"].forEach((metric) => {
    const pts = h.filter((x) => x[metric] != null).map((x) => ({ date: x.date, val: x[metric] }));
    if (pts.length >= 2) {
      const ref = window.LAB_REFS[metric];
      const showLow = ref?.low != null && ref.low > 0 ? ref.low : null;
      const showHigh = ref?.high != null && !["Hemoglobin", "Ferritin", "eGFR"].includes(metric) ? ref.high : null;
      charts.push(svgLine(metric, pts, ref?.unit || "", showLow, showHigh, "#0f766e"));
    }
  });

  return `
    <div class="card">
      <div class="card-head">
        <h2>Longitudinal History (${h.length} visits)</h2>
        <span class="muted small">Reflects live edits to current visit · Out-of-range points highlighted in red</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Date</th><th>Reason for Visit</th><th>BP</th><th>SpO₂</th><th>BMI</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
    <div class="chart-grid">${charts.join("")}</div>
  `;
}

// ---------- Client-Side Report Exports ----------
function exportReport(fmt) {
  closeModal("exportModal");
  const sc = activeScenario();
  const v = sc.vitals || {};
  const d = deriveVitals(v);
  const labs = sc.labs.map(classifyLab);
  const anl = state.analyses[sc.id] || buildDemoAnalysis(sc);
  const filename = `ayuyukti-report-${sc.id}-${sc.encounterDate}`;
  const engineLbl = anl.modelLabel || (anl.mode === "medgemma-webgpu" ? "MedGemma 2 E4B (WebGPU)" : "Simulated MedGemma");

  if (fmt === "json") {
    downloadBlob(`${filename}.json`, JSON.stringify({
      brand: "AyuYukti (आयुयुक्ति)",
      patient: sc.patient,
      encounterDate: sc.encounterDate,
      vitals: v,
      derivedVitals: d,
      labs,
      ecg: sc.ecg ? { ...sc.ecg, src: "[embedded]" } : null,
      radiology: sc.scans.map(({ src, ...rest }) => rest),
      analysis: anl,
      disclaimer: window.AYUYUKTI_DISCLAIMER,
    }, null, 2), "application/json");
    toast("Downloaded AyuYukti JSON report.", "ok");
    return;
  }
  if (fmt === "md") {
    const md = [
      `# AyuYukti (आयुयुक्ति) Health Intelligence Summary`,
      `> ${window.AYUYUKTI_DISCLAIMER}`,
      "",
      `- **Patient:** ${sc.patient.full_name} (${sc.patient.age}y ${sc.patient.sex}) · ID: ${sc.patient.mrn}`,
      `- **Allergies:** ${sc.patient.allergies || "None documented"}`,
      `- **Visit Date:** ${sc.encounterDate}`,
      `- **Chief Complaint:** ${sc.chiefComplaint}`,
      `- **Overall Priority:** ${anl.overallRisk}`,
      `- **AI Engine:** ${engineLbl}`,
      "",
      "## Kiosk Vitals",
      `- **BP:** ${v.bp_systolic ?? "—"}/${v.bp_diastolic ?? "—"} mmHg (MAP ${d.map ?? "—"}, ${(d.flags.bp || "normal").toUpperCase()})`,
      `- **Heart Rate:** ${v.heart_rate ?? "—"} bpm · **SpO₂:** ${v.spo2 ?? "—"}%`,
      `- **Temp:** ${v.temperature_c ?? "—"} °C · **Resp Rate:** ${v.respiratory_rate ?? "—"}/min`,
      `- **Weight / Height / BMI:** ${v.weight_kg ?? "—"} kg · ${v.height_cm ?? "—"} cm · BMI ${d.bmi ?? "—"} (${d.bmiCat || "—"})`,
      "",
      "## AI Integrated Summary",
      anl.summary,
      "",
      "## Blood Report",
      "| Parameter | Value | Reference | Flag |",
      "| --- | --- | --- | --- |",
      ...labs.map((l) => `| ${l.name} | ${l.value} ${l.unit} | ${l.low != null ? `${l.low}–${l.high}` : "—"} | ${l.flag.toUpperCase()} |`),
      "",
      "## ECG Summary",
      sc.ecg ? `- **${sc.ecg.rhythm}** (HR ${sc.ecg.hr} bpm, PR ${sc.ecg.prMs} ms, QRS ${sc.ecg.qrsMs} ms, QTc ${sc.ecg.qtcMs} ms)\n- ST Segment: ${sc.ecg.stSegment}\n- Interpretation: ${sc.ecg.interpretation}` : "- Not attached.",
      "",
      "## Radiology Studies & Reports",
      ...sc.scans.map((s) => `- **${s.modality} (${s.bodyRegion}):** *Findings:* ${s.reportFindings || "—"} | *Impression:* ${s.reportImpression || "—"}`),
      "",
      "## Synthesized Conditions",
      ...anl.conditions.map((c) => `- **${c.name}** (${c.level}): ${c.rationale}`),
      "",
      "## Suggested Next Steps",
      ...anl.steps.map((s) => `- ${s}`),
    ].join("\n");
    downloadBlob(`${filename}.md`, md, "text/markdown");
    toast("Downloaded AyuYukti Markdown report.", "ok");
    return;
  }

  // Popup-safe in-app print preview (works on standalone mobile PWAs & desktop)
  const area = document.getElementById("printArea");
  if (!area) return;
  area.innerHTML = `
    <h1>AyuYukti <span style="color:#0f766e;font-size:17px;">आयुयुक्ति</span> — Health Intelligence Summary</h1>
    <div style="color:#64748b;font-size:13px;">
      ${esc(sc.patient.full_name)} · ${sc.patient.age}y ${esc(sc.patient.sex)} · ID ${esc(sc.patient.mrn)} · Visit ${esc(sc.encounterDate)} · ${esc(engineLbl)}
      ${sc.patient.allergies && sc.patient.allergies !== "None documented" ? `<br/><strong style="color:#991b1b;">Allergy: ${esc(sc.patient.allergies)}</strong>` : ""}
    </div>
    <div class="print-warn"><strong>Disclaimer:</strong> ${esc(window.AYUYUKTI_DISCLAIMER)}</div>
    <h2>Kiosk Vitals</h2>
    <div class="print-vitals-grid">
      <div class="print-vital-box"><small>Blood Pressure</small><strong>${v.bp_systolic ?? "—"}/${v.bp_diastolic ?? "—"}</strong> <span class="small muted">MAP ${d.map ?? "—"}</span></div>
      <div class="print-vital-box"><small>Heart Rate</small><strong>${v.heart_rate ?? "—"} bpm</strong></div>
      <div class="print-vital-box"><small>SpO₂</small><strong>${v.spo2 ?? "—"}%</strong></div>
      <div class="print-vital-box"><small>Temperature</small><strong>${v.temperature_c ?? "—"} °C</strong></div>
      <div class="print-vital-box"><small>Resp Rate</small><strong>${v.respiratory_rate ?? "—"}/min</strong></div>
      <div class="print-vital-box"><small>BMI</small><strong>${d.bmi ?? "—"}</strong> <span class="small muted">${esc(d.bmiCat)}</span></div>
    </div>
    <h2>AI Integrated Summary (Priority: ${esc(anl.overallRisk)})</h2>
    <p>${esc(anl.summary)}</p>
    <h2>Blood Report</h2>
    <table><thead><tr><th>Parameter</th><th>Result</th><th>Reference</th><th>Flag</th></tr></thead>
    <tbody>${labs.map((l) => `<tr><td><strong>${esc(l.name)}</strong></td><td>${l.value} ${esc(l.unit)}</td><td>${l.low != null ? `${l.low}–${l.high}` : "—"}</td><td>${esc(l.flag.toUpperCase())}</td></tr>`).join("")}</tbody></table>
    <h2>ECG Report</h2>
    ${sc.ecg ? `<p><strong>${esc(sc.ecg.rhythm)}</strong> — HR ${sc.ecg.hr} bpm · PR ${sc.ecg.prMs} ms · QRS ${sc.ecg.qrsMs} ms · QTc ${sc.ecg.qtcMs} ms<br/><strong>ST Segment:</strong> ${esc(sc.ecg.stSegment)}<br/><strong>Interpretation:</strong> ${esc(sc.ecg.interpretation)}</p>` : "<p>Not attached.</p>"}
    <h2>Radiology Studies &amp; Written Reports</h2>
    <ul>${sc.scans.map((s) => `<li><strong>${esc(s.modality)} (${esc(s.bodyRegion)}):</strong> <em>Findings:</em> ${esc(s.reportFindings || "—")} <em>Impression:</em> ${esc(s.reportImpression || "—")}</li>`).join("")}</ul>
    <h2>Synthesized Conditions for Clinician Review</h2>
    <ul>${anl.conditions.map((c) => `<li><strong>${esc(c.name)}</strong> (${esc(c.level)}): ${esc(c.rationale)}</li>`).join("")}</ul>
    <h2>Suggested Next Steps</h2>
    <ul>${anl.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
  `;
  openModal("printPreviewModal");
}

function downloadBlob(name, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- Phone Camera Capture & Smart Intake ----------
let camStream = null;
let camFacing = "environment"; // rear camera by default on phones
let camCapturedDataUrl = null;

const CAM_GUIDES = {
  vitals_monitor: "Align vital monitor digits (BP, SpO₂, HR, Temp) inside frame",
  blood_report: "Flatten blood report & fill frame evenly for clear reading",
  ecg: "Capture full ECG rhythm strip horizontally inside frame",
  radiology_image: "Frame X-Ray / US / CT / MRI film or monitor evenly",
  radiology_report: "Capture Findings & Impression text clearly inside frame",
};

function updateCameraUiForCategory() {
  const cat = document.getElementById("camCategory").value;
  const isRad = cat === "radiology_image" || cat === "radiology_report";
  document.getElementById("camModalityWrap").hidden = !isRad;
  document.getElementById("camRegionWrap").hidden = !isRad;
  document.getElementById("camGuideText").textContent = CAM_GUIDES[cat] || "Align inside frame";
}

async function openCameraModal(defaultCategory = "vitals_monitor") {
  document.getElementById("camCategory").value = defaultCategory;
  camCapturedDataUrl = null;
  updateCameraUiForCategory();
  resetCameraUiState();
  openModal("cameraModal");
  await startCameraStream();
}

let pendingCameraExtract = null;

function resetCameraUiState() {
  pendingCameraExtract = null;
  document.getElementById("camCaptureStep").hidden = false;
  document.getElementById("camExtractReviewStep").hidden = true;
  const video = document.getElementById("camVideo");
  const preview = document.getElementById("camPreview");
  const guide = document.getElementById("camGuide");
  const fallback = document.getElementById("camFallback");
  video.hidden = false;
  preview.hidden = true;
  guide.hidden = false;
  fallback.hidden = true;
  document.getElementById("camLiveBtns").hidden = false;
  document.getElementById("camReviewBtns").hidden = true;
}

async function startCameraStream() {
  stopCameraStream();
  const video = document.getElementById("camVideo");
  const fallback = document.getElementById("camFallback");
  const msg = document.getElementById("camFallbackMsg");

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    video.hidden = true;
    document.getElementById("camGuide").hidden = true;
    document.getElementById("camLiveBtns").hidden = true;
    msg.textContent = "Live camera requires HTTPS (or localhost) and a modern mobile browser. Tap 'Native Camera / Photo' below to snap or choose a picture.";
    fallback.hidden = false;
    return;
  }

  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: camFacing }, width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false,
    });
    video.srcObject = camStream;
    await video.play();
  } catch (err) {
    video.hidden = true;
    document.getElementById("camGuide").hidden = true;
    document.getElementById("camLiveBtns").hidden = true;
    msg.textContent = "Camera permission was blocked or no live camera was found. Tap 'Native Camera / Photo' below to take a picture with your phone's camera app.";
    fallback.hidden = false;
  }
}

function stopCameraStream() {
  if (camStream) {
    camStream.getTracks().forEach((t) => t.stop());
    camStream = null;
  }
}

async function flipCamera() {
  camFacing = camFacing === "environment" ? "user" : "environment";
  await startCameraStream();
}

function resizeDataUrl(dataUrl, maxSide = 960, quality = 0.82) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function showCapturedPreview(dataUrl) {
  camCapturedDataUrl = dataUrl;
  stopCameraStream();
  document.getElementById("camCaptureStep").hidden = false;
  document.getElementById("camExtractReviewStep").hidden = true;
  document.getElementById("camVideo").hidden = true;
  document.getElementById("camGuide").hidden = true;
  document.getElementById("camFallback").hidden = true;
  const preview = document.getElementById("camPreview");
  preview.src = dataUrl;
  preview.hidden = false;
  document.getElementById("camLiveBtns").hidden = true;
  document.getElementById("camReviewBtns").hidden = false;
}

function captureFromLiveVideo() {
  const video = document.getElementById("camVideo");
  if (!video.videoWidth) {
    toast("Camera is still starting — wait a moment or use Native Camera.", "err");
    return;
  }
  const canvas = document.getElementById("camCanvas");
  const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  showCapturedPreview(canvas.toDataURL("image/jpeg", 0.84));
}

async function handleNativeCameraFile(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const compressed = await resizeDataUrl(reader.result, 960, 0.82);
    showCapturedPreview(compressed);
  };
  reader.readAsDataURL(file);
  e.target.value = "";
}

async function resetCameraToLive() {
  camCapturedDataUrl = null;
  resetCameraUiState();
  await startCameraStream();
}

function ensureCapturedList(sc) {
  if (!sc.capturedPhotos) sc.capturedPhotos = [];
  return sc.capturedPhotos;
}

function renderCapturedStrip(sc, category) {
  const list = (sc.capturedPhotos || []).filter((p) => p.category === category);
  if (!list.length) return "";
  return `
    <div style="margin-top:12px;">
      <div class="muted small"><strong>Captured Photos (${list.length})</strong> — tap to zoom/inspect</div>
      <div class="captured-strip">
        ${list.map((p) => `
          <div class="captured-chip-wrap">
            <div class="captured-chip" data-view-captured="${esc(p.id)}">
              <img src="${esc(p.src)}" alt="${esc(p.label)}" />
              <div>${esc(p.label)}</div>
            </div>
            <button type="button" class="cap-del-btn" data-del-captured="${esc(p.id)}" aria-label="Delete ${esc(p.label)}">×</button>
          </div>
        `).join("")}
      </div>
    </div>
  `;
}

function bindCapturedThumbs() {
  document.querySelectorAll("[data-view-captured]").forEach((el) => {
    el.addEventListener("click", () => {
      const p = (activeScenario().capturedPhotos || []).find((x) => x.id === el.dataset.viewCaptured);
      if (!p) return;
      activeViewerRoi = null;
      document.getElementById("viewerTitle").textContent = p.label;
      document.getElementById("viewerSubtitle").textContent = `Captured via camera · ${p.time}`;
      document.getElementById("viewerImg").src = p.src;
      document.getElementById("viewerNote").innerHTML = `<strong>Source:</strong> On-device phone camera capture<br/><strong>Status:</strong> ${esc(p.note || "Stored locally in browser").replace(/\n/g, "<br/>")}`;
      document.getElementById("vBright").value = 100;
      document.getElementById("vContrast").value = 100;
      document.getElementById("vZoom").value = 100;
      document.getElementById("vInvert").checked = false;
      document.getElementById("vAnnot").checked = false;
      applyViewer();
      openModal("viewerModal");
    });
  });

  document.querySelectorAll("[data-del-captured]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const sc = activeScenario();
      const list = ensureCapturedList(sc);
      const idx = list.findIndex((x) => x.id === btn.dataset.delCaptured);
      if (idx === -1) return;
      const removed = list.splice(idx, 1)[0];
      saveState();
      renderView();
      toast(`Deleted ${removed.label}.`, "ok", {
        undoLabel: "Undo",
        onUndo: () => {
          list.splice(Math.min(idx, list.length), 0, removed);
          saveState();
          renderView();
        },
      });
    });
  });
}

function backToPhotoReview() {
  document.getElementById("camCaptureStep").hidden = false;
  document.getElementById("camExtractReviewStep").hidden = true;
}

async function startExtractAndReview() {
  if (!camCapturedDataUrl) return;
  const sc = activeScenario();
  const cat = document.getElementById("camCategory").value;
  const modality = document.getElementById("camModality").value;
  const region = document.getElementById("camRegion").value.trim() || "Captured Region";
  const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const snap = mgSnapshot();
  const analyzeBtn = document.getElementById("camAnalyzeBtn");

  let visionText = "";
  let isLive = false;
  if (snap.isReady && window.MedGemmaEngine) {
    if (analyzeBtn) {
      analyzeBtn.disabled = true;
      analyzeBtn.textContent = "Extracting…";
    }
    try {
      toast("Analyzing captured photo on-device with MedGemma 2 E4B…", "ok");
      const res = await window.MedGemmaEngine.analyzeCapturedImage(camCapturedDataUrl, cat, { modality, region });
      visionText = res?.text || "";
      isLive = Boolean(visionText);
    } catch (err) {
      toast(`Vision extraction failed (${err?.message || err}) — enter or edit values manually below.`, "err");
    } finally {
      if (analyzeBtn) {
        analyzeBtn.disabled = false;
        analyzeBtn.textContent = "Extract & Review";
      }
    }
  }

  pendingCameraExtract = { cat, modality, region, timeStr, src: camCapturedDataUrl, visionText, isLive };

  document.getElementById("camReviewThumb").src = camCapturedDataUrl;
  const badgeEl = document.getElementById("camReviewModeBadge");
  badgeEl.className = `badge ${isLive ? "b-live" : "b-info"}`;
  badgeEl.textContent = isLive ? "LIVE MEDGEMMA VISION" : "DEMO EXTRACT · EDITABLE";

  const fieldsEl = document.getElementById("camReviewFields");
  if (cat === "vitals_monitor") {
    const bpMatch = visionText.match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
    const hrMatch = visionText.match(/\b(?:hr|pulse|heart rate)\D{0,10}(\d{2,3})/i);
    const spo2Match = visionText.match(/\b(?:spo2|o2|oxygen)\D{0,10}(\d{2,3})/i);
    const tempMatch = visionText.match(/\b(?:temp)\D{0,10}(\d{2}(?:\.\d)?)/i);
    const defSys = bpMatch ? Number(bpMatch[1]) : Math.max(95, (sc.vitals.bp_systolic || 138) + 2);
    const defDia = bpMatch ? Number(bpMatch[2]) : (sc.vitals.bp_diastolic || 88);
    const defHr = hrMatch ? Number(hrMatch[1]) : (sc.vitals.heart_rate || 82);
    const defSpo2 = spo2Match ? Number(spo2Match[1]) : (sc.vitals.spo2 || 96);
    const defTemp = tempMatch ? Number(tempMatch[1]) : (sc.vitals.temperature_c || 36.8);
    document.getElementById("camReviewTitle").textContent = "Review Extracted Vital Monitor Readings";
    fieldsEl.innerHTML = `
      <div class="form-grid" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr));">
        <label>BP Systolic<input type="number" id="revBpSys" value="${defSys}" /></label>
        <label>BP Diastolic<input type="number" id="revBpDia" value="${defDia}" /></label>
        <label>Heart Rate<input type="number" id="revHr" value="${defHr}" /></label>
        <label>SpO₂ (%)<input type="number" step="0.5" id="revSpo2" value="${defSpo2}" /></label>
        <label>Temp (°C)<input type="number" step="0.1" id="revTemp" value="${defTemp}" /></label>
      </div>
      ${visionText ? `<div class="muted small"><strong>Raw extraction:</strong> ${esc(visionText)}</div>` : `<div class="muted small">Confirm or adjust monitor values above before updating Kiosk Vitals.</div>`}
    `;
  } else if (cat === "blood_report") {
    const prefill = isLive ? visionText : "CRP: 26.2 mg/L\nFasting Glucose: 136 mg/dL";
    document.getElementById("camReviewTitle").textContent = "Review Extracted Blood Report Markers";
    fieldsEl.innerHTML = `
      <label>Extracted Lab Text (one parameter per line — edit before merging)
        <textarea id="revLabText" rows="5">${esc(prefill)}</textarea>
      </label>
      <div class="muted small">Only recognized numeric parameters are merged into the patient's Blood Report.</div>
    `;
  } else if (cat === "ecg") {
    const prefill = isLive
      ? visionText
      : `${ensureEcg(sc).interpretation || ""}\n[Phone-captured ECG strip at ${timeStr} — ready for clinician review.]`.trim();
    document.getElementById("camReviewTitle").textContent = "Review ECG Note Before Saving";
    fieldsEl.innerHTML = `
      <label>ECG Interpretation / Notes
        <textarea id="revEcgNote" rows="5">${esc(prefill)}</textarea>
      </label>
    `;
  } else {
    const fMatch = visionText.match(/Findings\s*:\s*([\s\S]*?)(?:\n\s*Impression\s*:|$)/i);
    const iMatch = visionText.match(/Impression\s*:\s*([\s\S]*)$/i);
    const defFindings = fMatch?.[1]?.trim() || visionText || (cat === "radiology_report"
      ? `Written ${modality} report photographed at ${timeStr}. Edit findings here before saving.`
      : `Phone-captured ${modality} image (${timeStr}). Add preliminary findings if available.`);
    const defImpression = iMatch?.[1]?.trim() || (isLive
      ? `Preliminary on-device MedGemma 2 E4B observation (${timeStr}) — verify with formal radiologist read.`
      : "Attached for cross-modal correlation with vitals, ECG, and blood panel.");
    document.getElementById("camReviewTitle").textContent = `Review ${modality} Study & Report`;
    fieldsEl.innerHTML = `
      <label>Study Label / Body Region
        <input type="text" id="revRadRegion" value="${esc(cat === "radiology_report" ? `${region} (Report Photo)` : region)}" />
      </label>
      <label>Findings
        <textarea id="revRadFindings" rows="3">${esc(defFindings)}</textarea>
      </label>
      <label>Impression
        <textarea id="revRadImpression" rows="2">${esc(defImpression)}</textarea>
      </label>
    `;
  }

  document.getElementById("camCaptureStep").hidden = true;
  document.getElementById("camExtractReviewStep").hidden = false;
}

function saveReviewedCapture(runAiAfter) {
  if (!pendingCameraExtract) return;
  const { cat, modality, timeStr, src, visionText, isLive } = pendingCameraExtract;
  const sc = activeScenario();
  const photos = ensureCapturedList(sc);
  let targetTab = "overview";

  if (cat === "vitals_monitor") {
    const sys = Number(document.getElementById("revBpSys")?.value);
    const dia = Number(document.getElementById("revBpDia")?.value);
    const hr = Number(document.getElementById("revHr")?.value);
    const spo2 = Number(document.getElementById("revSpo2")?.value);
    const temp = Number(document.getElementById("revTemp")?.value);
    if (!Number.isNaN(sys) && sys > 0) sc.vitals.bp_systolic = sys;
    if (!Number.isNaN(dia) && dia > 0) sc.vitals.bp_diastolic = dia;
    if (!Number.isNaN(hr) && hr > 0) sc.vitals.heart_rate = hr;
    if (!Number.isNaN(spo2) && spo2 > 0) sc.vitals.spo2 = spo2;
    if (!Number.isNaN(temp) && temp > 0) sc.vitals.temperature_c = temp;
    photos.unshift({
      id: `cap-${Date.now()}`,
      category: cat,
      label: `Vital Monitor (${timeStr})`,
      time: timeStr,
      src,
      note: isLive ? `Verified MedGemma Vision:\n${visionText}` : "Verified & applied to Kiosk Vitals.",
    });
    toast("Vitals updated from captured photo.", "ok");
    targetTab = "overview";
  } else if (cat === "blood_report") {
    const text = document.getElementById("revLabText")?.value || "";
    const parsed = parseLabText(text);
    if (parsed.length) {
      const map = new Map(sc.labs.map((l) => [classifyLab(l).name.toLowerCase(), l]));
      parsed.forEach((l) => map.set(l.name.toLowerCase(), { name: l.name, value: l.value }));
      sc.labs = [...map.values()];
    }
    photos.unshift({
      id: `cap-${Date.now()}`,
      category: cat,
      label: `Blood Report (${timeStr})`,
      time: timeStr,
      src,
      note: text ? `Verified lab extract:\n${text}` : "Attached to Blood Report.",
    });
    toast(parsed.length ? `Merged ${parsed.length} verified lab marker(s)!` : "Blood report photo saved.", "ok");
    targetTab = "labs";
  } else if (cat === "ecg") {
    const ecg = ensureEcg(sc);
    ecg.src = src;
    ecg.interpretation = document.getElementById("revEcgNote")?.value.trim() || ecg.interpretation;
    toast("ECG strip & notes saved.", "ok");
    targetTab = "ecg";
  } else {
    const revRegion = document.getElementById("revRadRegion")?.value.trim() || "Captured Region";
    sc.scans.push({
      id: `sc-cam-${Date.now()}`,
      modality,
      bodyRegion: revRegion,
      reportStatus: "warning",
      reportFindings: document.getElementById("revRadFindings")?.value.trim() || "",
      reportImpression: document.getElementById("revRadImpression")?.value.trim() || "",
      src,
      roi: null,
    });
    toast(`${modality} study saved.`, "ok");
    targetTab = "imaging";
  }

  pendingCameraExtract = null;
  saveState();
  closeModal("cameraModal");
  if (runAiAfter) {
    switchTab("analysis");
    runSimulatedAnalysis();
  } else {
    switchTab(targetTab);
  }
}

function commitCapturedPhoto() {
  if (!camCapturedDataUrl) return;
  const sc = activeScenario();
  const cat = document.getElementById("camCategory").value;
  const modality = document.getElementById("camModality").value;
  const region = document.getElementById("camRegion").value.trim() || "Captured Region";
  const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const photos = ensureCapturedList(sc);
  let targetTab = "overview";

  if (cat === "vitals_monitor") {
    photos.unshift({ id: `cap-${Date.now()}`, category: cat, label: `Vital Monitor (${timeStr})`, time: timeStr, src: camCapturedDataUrl, note: "Attached to Kiosk Vitals." });
    toast("Vital monitor photo attached.", "ok");
    targetTab = "overview";
  } else if (cat === "blood_report") {
    photos.unshift({ id: `cap-${Date.now()}`, category: cat, label: `Blood Report (${timeStr})`, time: timeStr, src: camCapturedDataUrl, note: "Attached to Blood Report." });
    toast("Blood report photo attached.", "ok");
    targetTab = "labs";
  } else if (cat === "ecg") {
    const ecg = ensureEcg(sc);
    ecg.src = camCapturedDataUrl;
    toast("ECG photo attached.", "ok");
    targetTab = "ecg";
  } else {
    sc.scans.push({
      id: `sc-cam-${Date.now()}`,
      modality,
      bodyRegion: cat === "radiology_report" ? `${region} (Report Photo)` : region,
      reportStatus: "warning",
      reportFindings: `Phone-captured ${modality} (${timeStr}). Attached for review.`,
      reportImpression: "",
      src: camCapturedDataUrl,
      roi: null,
    });
    toast(`${modality} photo attached.`, "ok");
    targetTab = "imaging";
  }

  saveState();
  closeModal("cameraModal");
  switchTab(targetTab);
}

// ---------- Tab: AyuYukti AI Chat ----------
let chatTyping = false;
let chatRecognition = null;

function ensureChats() {
  if (!state.chats) state.chats = {};
  const sc = activeScenario();
  if (!state.chats[sc.id] || !state.chats[sc.id].length) {
    state.chats[sc.id] = [{
      role: "assistant",
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      text: `Namaste! I'm **AyuYukti Chat** (simulated MedGemma demo). I have **${sc.patient.full_name}**'s kiosk vitals, ${sc.labs.length} blood markers, ECG, ${sc.scans.length} radiology study(ies) & written reports, and ${sc.history.length} visit(s) in context.\n\nAsk me anything about this patient's results, trends, red flags, or ask me to explain them in simple words.`,
    }];
  }
  return state.chats[sc.id];
}

function formatChatText(raw) {
  const lines = String(raw || "").split("\n");
  const out = [];
  let inList = false;
  const inlineFmt = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("- ") || trimmed.startsWith("• ")) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${inlineFmt(trimmed.slice(2))}</li>`);
    } else {
      if (inList) { out.push("</ul>"); inList = false; }
      if (trimmed) out.push(`<div style="margin-bottom:4px;">${inlineFmt(trimmed)}</div>`);
    }
  });
  if (inList) out.push("</ul>");
  return out.join("");
}

function suggestedChips(sc) {
  const chips = [
    "Summarize overall status",
    "What are the red flags?",
    "Explain ECG & heart risk",
    "Summarize blood report",
    "Explain radiology reports",
    "Show trends since first visit",
    "Explain in simple words",
    "Questions for the doctor",
  ];
  if (sc.patient.allergies && sc.patient.allergies !== "None documented") {
    chips.push("Any allergy precautions?");
  }
  return chips;
}

function generateChatReply(question, sc) {
  const q = question.toLowerCase();
  const v = sc.vitals;
  const d = deriveVitals(v);
  const labs = sc.labs.map(classifyLab);
  const abnormal = labs.filter((l) => !["normal", "unknown"].includes(l.flag));
  const labMap = Object.fromEntries(labs.map((l) => [l.name, l]));
  const ecgC = classifyEcg(sc.ecg);
  const anl = buildDemoAnalysis(sc);

  // Simple / plain-language explanation
  if (q.includes("simple") || q.includes("patient") || q.includes("layman") || q.includes("plain")) {
    const bullets = [];
    if (d.flags.bp === "critical" || d.flags.bp === "high") bullets.push(`- Your blood pressure (**${v.bp_systolic}/${v.bp_diastolic}**) is higher than ideal and needs doctor review.`);
    if (v.spo2 < 95) bullets.push(`- Your oxygen level (**${v.spo2}%**) is slightly lower than normal (usually 95% or above).`);
    if (abnormal.length) bullets.push(`- **${abnormal.length}** out of ${labs.length} blood tests are outside the typical range (notably ${abnormal.slice(0, 3).map((l) => l.name).join(", ")}).`);
    if (sc.ecg) bullets.push(`- Your heart trace (ECG) shows **${sc.ecg.rhythm}**${ecgC.status === "critical" ? " — this needs prompt heart specialist review." : "."}`);
    if (sc.scans.length) bullets.push(`- Your scan report(s) highlight: ${sc.scans.map((s) => `${s.modality} (${s.bodyRegion})`).join(", ")}.`);
    return `Here is a plain-language summary for **${sc.patient.full_name}**:\n${bullets.join("\n")}\n\nNext best step: ${anl.steps[0]} (Please review all results with a qualified doctor.)`;
  }

  // Red flags / urgent / emergency
  if (q.includes("red flag") || q.includes("urgent") || q.includes("emergency") || q.includes("priority") || q.includes("danger")) {
    if (anl.redFlags.length) {
      return `**Overall Priority: ${anl.overallRisk}**\nPriority alerts identified from the combined data:\n${anl.redFlags.map((r) => `- ${r}`).join("\n")}\n\nPrompt clinician evaluation is advised.`;
    }
    return `**Overall Priority: ${anl.overallRisk}**\nNo acute critical red flags were triggered by the current numeric vitals, ECG, or lab thresholds — continue monitoring flagged items (${abnormal.map((l) => l.name).slice(0, 4).join(", ") || "none"}).`;
  }

  // Allergies / medications / precautions
  if (q.includes("allerg") || q.includes("medic") || q.includes("drug") || q.includes("tablet") || q.includes("antibiotic")) {
    const allergy = sc.patient.allergies || "None documented";
    return `**Documented Allergies:** ${allergy}\n- Always verify allergies before prescribing any new medication (such as antibiotics or antiplatelet agents).\n- **Note:** AyuYukti is a decision-support demo and does **not** prescribe dosages or medications — your physician will decide therapy.`;
  }

  // ECG / heart / rhythm / cardiac
  if (q.includes("ecg") || q.includes("ekg") || q.includes("heart") || q.includes("rhythm") || q.includes("qtc") || q.includes("cardiac") || q.includes("troponin") || q.includes("chest pain")) {
    if (!sc.ecg) return "No ECG is currently attached for this visit. Use the **ECG** tab or **📷 Camera** to capture one.";
    const trop = labMap["Troponin I"];
    return `**ECG Summary (${badge(ecgC.status).replace(/<[^>]+>/g, "")}):**\n- **Rhythm:** ${sc.ecg.rhythm} (HR **${sc.ecg.hr} bpm**)\n- **Intervals:** PR ${sc.ecg.prMs} ms · QRS ${sc.ecg.qrsMs} ms · QTc **${sc.ecg.qtcMs} ms**\n- **ST / T-Wave:** ${sc.ecg.stSegment}\n- **Interpretation:** ${sc.ecg.interpretation}${trop ? `\n- **Correlated Lab:** Troponin I is **${trop.value} ${trop.unit}** (${trop.flag.toUpperCase()}).` : ""}`;
  }

  // Radiology / scans / X-ray / CT / MRI / ultrasound
  if (q.includes("x-ray") || q.includes("xray") || q.includes("ct") || q.includes("mri") || q.includes("ultrasound") || q.includes("scan") || q.includes("radiol") || q.includes("report") && !q.includes("blood") || q.includes("nodule") || q.includes("liver") || q.includes("thyroid") || q.includes("brain")) {
    if (!sc.scans.length) return "No radiology studies are attached yet. Open **Radiology & Reports** or tap **📷 Camera** to add one.";
    const targetMod = q.includes("mri") || q.includes("brain") ? "MRI"
      : q.includes("ct") || q.includes("nodule") ? "CT"
      : q.includes("ultrasound") || q.includes("liver") || q.includes("thyroid") ? "Ultrasound"
      : q.includes("x-ray") || q.includes("xray") ? "X-ray" : null;
    const picked = targetMod ? sc.scans.filter((s) => s.modality === targetMod) : sc.scans;
    const list = picked.length ? picked : sc.scans;
    return `**Radiology Images & Written Reports (${list.length}):**\n${list.map((s) => `- **${s.modality} — ${s.bodyRegion}:** *Findings:* ${s.reportFindings || "—"} | *Impression:* ${s.reportImpression || "—"}`).join("\n")}`;
  }

  // Blood / labs / specific biomarkers
  if (q.includes("blood") || q.includes("lab") || q.includes("hba1c") || q.includes("sugar") || q.includes("glucose") || q.includes("diabet") || q.includes("ldl") || q.includes("cholesterol") || q.includes("anemia") || q.includes("hemoglobin") || q.includes("iron") || q.includes("ferritin") || q.includes("tsh") || q.includes("kidney") || q.includes("egfr") || q.includes("creatinine") || q.includes("potassium") || q.includes("alt") || q.includes("crp") || q.includes("wbc") || q.includes("vitamin")) {
    if (!abnormal.length) return `All ${labs.length} recorded blood markers are within reference ranges.`;
    return `**Blood Report Highlights (${abnormal.length} flagged of ${labs.length}):**\n${abnormal.map((l) => `- **${l.name}:** ${l.value} ${l.unit} (${l.flag.replace("_", " ").toUpperCase()}${l.low != null ? `, ref ${l.low}–${l.high}` : ""})`).join("\n")}\n\nWant me to correlate these with the ECG or radiology reports?`;
  }

  // Vitals / BP / SpO2 / temp / BMI
  if (q.includes("vital") || q.includes("bp") || q.includes("pressure") || q.includes("spo2") || q.includes("oxygen") || q.includes("fever") || q.includes("temp") || q.includes("bmi") || q.includes("weight") || q.includes("kiosk")) {
    return `**Kiosk Vitals Snapshot:**\n- **BP:** ${v.bp_systolic}/${v.bp_diastolic} mmHg (MAP ${d.map ?? "—"}, status: ${d.flags.bp || "normal"})\n- **Heart Rate:** ${v.heart_rate} bpm · **SpO₂:** ${v.spo2}%\n- **Temperature:** ${v.temperature_c} °C · **Resp Rate:** ${v.respiratory_rate}/min\n- **BMI:** ${d.bmi ?? "—"} (${d.bmiCat || "—"})`;
  }

  // Trends / history / compare
  if (q.includes("trend") || q.includes("history") || q.includes("previous") || q.includes("prior") || q.includes("change") || q.includes("compare") || q.includes("worse") || q.includes("better")) {
    if (sc.history.length < 2) return "Only one visit is recorded so far — add follow-up visits to compare trends.";
    const first = sc.history[0];
    const last = sc.history[sc.history.length - 1];
    const lines = [`- **BP:** ${first.bp_sys}/${first.bp_dia} → **${last.bp_sys}/${last.bp_dia} mmHg**`];
    if (first.spo2 != null && last.spo2 != null) lines.push(`- **SpO₂:** ${first.spo2}% → **${last.spo2}%**`);
    ["HbA1c", "LDL", "Fasting Glucose", "Hemoglobin", "CRP", "ALT (SGPT)", "TSH", "Ferritin", "Creatinine", "eGFR"].forEach((k) => {
      if (first[k] != null && last[k] != null) {
        const diff = Math.round((last[k] - first[k]) * 100) / 100;
        const dir = diff > 0 ? "↑" : diff < 0 ? "↓" : "→";
        lines.push(`- **${k}:** ${first[k]} → **${last[k]}** (${dir} ${Math.abs(diff)})`);
      }
    });
    return `**Longitudinal Trends (${first.date} → ${last.date}):**\n${lines.join("\n")}`;
  }

  // Questions for clinician / next steps
  if (q.includes("question") || q.includes("doctor") || q.includes("ask") || q.includes("next") || q.includes("step") || q.includes("follow")) {
    return `**Suggested Discussion Points for the Clinician:**\n${anl.steps.map((s) => `- ${s}`).join("\n")}${sc.patient.allergies && sc.patient.allergies !== "None documented" ? `\n- Confirm documented allergy (**${sc.patient.allergies}**) before any treatment changes.` : ""}`;
  }

  // Default integrated summary
  return `**AyuYukti Integrated Snapshot — ${sc.patient.full_name} (${anl.overallRisk} Priority):**\n${anl.summary}\n\n**Top Conditions for Review:**\n${anl.conditions.slice(0, 4).map((c) => `- **${c.name}** (${c.level}): ${c.rationale}`).join("\n")}\n\n*Try asking about "red flags", "ECG", "blood report", "radiology reports", "trends", or "explain in simple words".*`;
}

function renderChat() {
  const sc = activeScenario();
  const msgs = ensureChats();
  const chips = suggestedChips(sc);
  const voiceOk = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const snap = mgSnapshot();
  const isLive = snap.isReady;

  return `
    <div class="chat-shell">
      <div class="chat-header">
        <div>
          <div class="chat-header-title">
            💬 AyuYukti AI Chat
            <span class="badge ${isLive ? "b-live" : "b-info"}" style="font-size:9px;">${isLive ? "Live MedGemma 2 E4B" : "Simulated MedGemma"}</span>
          </div>
          <div class="chat-header-sub">In context: ${esc(sc.patient.full_name)} · Kiosk Vitals · ${sc.labs.length} Labs · ECG · ${sc.scans.length} Scan(s) &amp; Reports</div>
        </div>
        <div class="chat-header-actions">
          <button class="btn btn-outline btn-sm" id="chatModelBtn" style="background:rgba(255,255,255,0.12);color:#fff;border-color:rgba(255,255,255,0.28);">⚙ ${isLive ? "Live Model" : "Load Model"}</button>
          <button class="btn btn-outline btn-sm" id="clearChatBtn" style="background:rgba(255,255,255,0.12);color:#fff;border-color:rgba(255,255,255,0.28);">Clear</button>
        </div>
      </div>

      <div class="chat-messages" id="chatMessages">
        ${msgs.map((m, idx) => `
          <div class="chat-msg ${esc(m.role)}" data-msg-idx="${idx}">
            ${m.role === "assistant" && m.thought ? `
              <details class="thought-details">
                <summary>Reasoning Trace</summary>
                <pre>${esc(m.thought)}</pre>
              </details>
            ` : ""}
            <div class="chat-msg-body">${m.role === "assistant" ? formatChatText(m.text) : esc(m.text)}</div>
            <span class="chat-msg-meta">${m.role === "assistant" ? `${esc(m.sourceLabel || "AyuYukti")} · ` : ""}${esc(m.time || "")}</span>
          </div>
        `).join("")}
        ${chatTyping && !isLive ? `
          <div class="chat-msg assistant">
            <div class="chat-typing"><span></span><span></span><span></span></div>
          </div>
        ` : ""}
      </div>

      <div class="chat-chips">
        ${chips.map((c) => `<button type="button" class="chat-chip" data-chip="${esc(c)}">${esc(c)}</button>`).join("")}
      </div>

      <form class="chat-composer" id="chatForm">
        ${voiceOk ? `<button type="button" class="chat-mic-btn" id="chatMicBtn" title="Voice input">🎤</button>` : ""}
        ${isLive ? `
          <label class="chat-img-toggle" title="Include ECG & top radiology scan image with next message">
            <input type="checkbox" id="chatAttachImagesChk" ${chatAttachImages ? "checked" : ""} />
            <span>📷 Images</span>
          </label>
        ` : ""}
        <input type="text" id="chatInput" autocomplete="off" placeholder="Ask about vitals, blood tests, ECG, scans, or red flags…" />
        ${chatTyping && isLive
          ? `<button type="button" class="btn btn-danger" id="chatStopBtn">Stop</button>`
          : `<button type="submit" class="btn btn-primary" ${chatTyping ? "disabled" : ""}>Send</button>`}
      </form>
    </div>
  `;
}

function bindChat() {
  const scrollEl = document.getElementById("chatMessages");
  if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;

  document.getElementById("chatModelBtn")?.addEventListener("click", () => openModelModal());

  document.getElementById("chatAttachImagesChk")?.addEventListener("change", (e) => {
    chatAttachImages = e.target.checked;
  });

  document.getElementById("chatStopBtn")?.addEventListener("click", () => {
    window.MedGemmaEngine?.cancelGeneration();
  });

  document.getElementById("clearChatBtn").addEventListener("click", () => {
    window.MedGemmaEngine?.cancelGeneration();
    const sc = activeScenario();
    if (!state.chats) state.chats = {};
    state.chats[sc.id] = [];
    saveState();
    renderView();
    toast("Chat cleared for this patient.", "ok");
  });

  document.querySelectorAll("[data-chip]").forEach((btn) => {
    btn.addEventListener("click", () => sendChatMessage(btn.dataset.chip));
  });

  document.getElementById("chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("chatInput");
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    sendChatMessage(text);
  });

  const micBtn = document.getElementById("chatMicBtn");
  if (micBtn) {
    micBtn.addEventListener("click", () => {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) return;
      if (chatRecognition) {
        try { chatRecognition.stop(); } catch { /* ignore */ }
        chatRecognition = null;
        micBtn.classList.remove("listening");
        return;
      }
      chatRecognition = new SR();
      chatRecognition.lang = "en-IN";
      chatRecognition.interimResults = false;
      micBtn.classList.add("listening");
      chatRecognition.onresult = (ev) => {
        const transcript = ev.results?.[0]?.[0]?.transcript || "";
        if (transcript) sendChatMessage(transcript);
      };
      chatRecognition.onerror = () => toast("Voice input cancelled or unavailable.", "err");
      chatRecognition.onend = () => {
        micBtn.classList.remove("listening");
        chatRecognition = null;
      };
      chatRecognition.start();
    });
  }
}

async function sendChatMessage(text) {
  if (chatTyping) return;
  const sc = activeScenario();
  const msgs = ensureChats();
  const snap = mgSnapshot();
  const nowStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  msgs.push({ role: "user", text, time: nowStr });
  chatTyping = true;

  if (snap.isReady && window.MedGemmaEngine) {
    const historySnapshot = msgs.slice(0, -1);
    const assistantMsg = {
      role: "assistant",
      text: "Thinking…",
      thought: "",
      sourceLabel: "MedGemma 2 E4B",
      time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };
    msgs.push(assistantMsg);
    const msgIdx = msgs.length - 1;
    saveState();
    renderView();

    const updateBubble = () => {
      const container = document.getElementById("chatMessages");
      const el = container?.querySelector(`[data-msg-idx="${msgIdx}"]`);
      if (!el) return;
      const bodyEl = el.querySelector(".chat-msg-body");
      if (bodyEl) bodyEl.innerHTML = formatChatText(assistantMsg.text);
      if (assistantMsg.thought) {
        let details = el.querySelector(".thought-details");
        if (!details) {
          details = document.createElement("details");
          details.className = "thought-details";
          details.innerHTML = `<summary>Reasoning Trace</summary><pre></pre>`;
          el.insertBefore(details, bodyEl);
        }
        details.querySelector("pre").textContent = assistantMsg.thought;
      }
      if (container) container.scrollTop = container.scrollHeight;
    };

    try {
      const res = await window.MedGemmaEngine.runChat(sc, historySnapshot, text, {
        helpers: { deriveVitals, classifyLab, classifyEcg },
        includeImages: chatAttachImages,
        onThought: (fullThought) => {
          assistantMsg.thought = fullThought;
          updateBubble();
        },
        onText: (fullText) => {
          assistantMsg.text = fullText;
          updateBubble();
        },
      });
      assistantMsg.text = res?.text || assistantMsg.text || "(No response generated.)";
      assistantMsg.thought = res?.thought || assistantMsg.thought;
      assistantMsg.time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (err) {
      toast(`MedGemma chat failed (${err?.message || err}) — using simulated fallback.`, "err");
      assistantMsg.text = generateChatReply(text, sc);
      assistantMsg.sourceLabel = "Simulated Fallback";
      assistantMsg.time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } finally {
      chatTyping = false;
      saveState();
      renderView();
    }
    return;
  }

  saveState();
  renderView();
  await new Promise((r) => setTimeout(r, 420));
  const reply = generateChatReply(text, sc);
  msgs.push({
    role: "assistant",
    text: reply,
    sourceLabel: "AyuYukti",
    time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  });
  chatTyping = false;
  saveState();
  renderView();
}

// ---------- Boot ----------
setupPWA();
setupMedGemmaUI();
bindGlobal();
renderAll();
