import { RelightEngine, PORTRAIT_REEL_DURATION } from "./engine.js?v=9";

const ARTWORKS = [
  {
    id: "dunhuang",
    name: "敦煌石窟",
    caption: "敦煌石窟 · 千年彩塑深浮雕与青铜熏炉，提灯扫过即见浮尘与明暗起伏",
    color: "./assets/dunhuang-color.webp?v=3",
    depth: "./assets/dunhuang-depth.webp?v=3",
    normal: "./assets/dunhuang-normal.webp?v=3",
    defaults: {
      preset: 0,
      depthScale: 0.50,
      normalStrength: 1.45,
      lightIntensity: 2.65,
      specularPower: 0.56,
      ambient: 0.03,
      dustStyle: 0.0,
    },
  },
  {
    id: "cyber",
    name: "雨夜深巷",
    caption: "雨夜深巷 · 极深单点透视与湿滑石板路，推荐「赛博」双色霓虹与 3D 环绕",
    color: "./assets/cyber-color.webp?v=3",
    depth: "./assets/cyber-depth.webp?v=3",
    normal: "./assets/cyber-normal.webp?v=3",
    defaults: {
      preset: 1,
      depthScale: 0.70,
      normalStrength: 1.38,
      lightIntensity: 2.75,
      specularPower: 0.96,
      ambient: 0.04,
      dustStyle: 1.0,
    },
  },
  {
    id: "watch",
    name: "开盖怀表",
    caption: "开盖怀表 · 立体雕花金盖、巴洛克夹板与蓝钢螺丝在暗室提灯下实时流光",
    color: "./assets/watch-color.webp?v=3",
    depth: "./assets/watch-depth.webp?v=3",
    normal: "./assets/watch-normal.webp?v=3",
    defaults: {
      preset: 0,
      depthScale: 0.46,
      normalStrength: 1.62,
      lightIntensity: 2.60,
      specularPower: 1.15,
      ambient: 0.03,
      dustStyle: 0.0,
    },
  },
];

const PRESET_MAP = { lantern: 0, cyber: 1, daylight: 2, storm: 3 };
const REVEAL_LABELS = {
  1: "原始 2D 图（拖动 ⇄ 对比）",
  2: "Depth 深度热力图（拖动 ⇄ 对比）",
  3: "Normal 切线法线图（拖动 ⇄ 对比）",
  4: "原图 | Depth | Normal | 3D 重打光",
};

const canvas = document.getElementById("gl-canvas");
const loader = document.getElementById("loader");
const tabsContainer = document.getElementById("artwork-tabs");
const artworkCaption = document.getElementById("artwork-caption");
const artworkPlaque = document.getElementById("artwork-plaque");
const revealBadge = document.getElementById("reveal-badge");
const revealRightLabel = document.getElementById("reveal-right-label");
const cinemaExit = document.getElementById("cinema-exit");
const cinemaExitText = document.getElementById("cinema-exit-text");
const splitHandle = document.getElementById("split-handle");
const quadLabels = document.getElementById("quad-labels");
const hudBottom = document.getElementById("hud-bottom");
const dockHint = document.getElementById("dock-hint");

const btnReel = document.getElementById("btn-reel");
const btnCinema = document.getElementById("btn-cinema");
const btnRecord = document.getElementById("btn-record");
const btnUpload = document.getElementById("btn-upload");
const btnHideHud = document.getElementById("btn-hide-hud");
const btnTuneToggle = document.getElementById("btn-tune-toggle");
const btnResetCam = document.getElementById("btn-reset-cam");
const btnFlash = document.getElementById("btn-flash");
const tunePanel = document.getElementById("tune-panel");

const engine = new RelightEngine(canvas);
let currentArtworkIdx = 0;

// MediaRecorder state for 60 FPS built-in video capture
let recorder = null;
let recordedChunks = [];
let recordTimer = null;
let recordStartTs = 0;
let recordStarting = false; // guards double-clicks while artworks preload
// Hidden switch for the vertical social cut: ?reel=portrait makes 录制 capture the 9:16 reel at 1080×1920
const PORTRAIT_REEL = new URLSearchParams(location.search).get("reel") === "portrait";

// Build Minimal Underline Artwork Tabs
ARTWORKS.forEach((art, idx) => {
  const btn = document.createElement("button");
  btn.className = "artwork-tab" + (idx === 0 ? " active" : "");
  btn.dataset.idx = String(idx);
  btn.innerHTML = `<span class="tab-idx">0${idx + 1}</span><span>${art.name}</span>`;
  btn.addEventListener("click", () => selectArtwork(idx));
  tabsContainer.appendChild(btn);
});

function syncBottomOverlaysPosition() {
  if (!hudBottom || document.body.classList.contains("hud-hidden")) return;
  const rect = hudBottom.getBoundingClientRect();
  const baseAboveDock = Math.max(88, Math.round(window.innerHeight - rect.top + 10));
  if (artworkPlaque) {
    artworkPlaque.style.bottom = `${baseAboveDock}px`;
  }
  const quadOffset = baseAboveDock + (artworkPlaque && getComputedStyle(artworkPlaque).display !== "none" ? artworkPlaque.offsetHeight + 8 : 6);
  quadLabels.style.bottom = `${quadOffset}px`;
}

window.addEventListener("resize", () => requestAnimationFrame(syncBottomOverlaysPosition));

function updateSplitHandleUI() {
  const s = engine.state;
  const showHandle = !engine.cinema.active && s.isPoints === 0 && s.revealMode >= 1 && s.revealMode <= 3;
  splitHandle.classList.toggle("hidden", !showHandle);
  if (showHandle) {
    splitHandle.style.left = `${(s.splitX * 100).toFixed(2)}%`;
  }
  const showQuad = s.isPoints === 0 && s.revealMode === 4;
  quadLabels.classList.toggle("hidden", !showQuad);
  requestAnimationFrame(syncBottomOverlaysPosition);
}

function syncUiFromState() {
  const s = engine.state;
  const setSlider = (id, valId, val, fmt = (v) => v.toFixed(2)) => {
    const el = document.getElementById(id);
    const out = document.getElementById(valId);
    if (el) el.value = String(val);
    if (out) out.textContent = fmt(val);
  };

  setSlider("ctrl-depth", "val-depth", s.depthScale);
  setSlider("ctrl-normal", "val-normal", s.normalStrength);
  setSlider("ctrl-intensity", "val-intensity", s.lightIntensity);
  setSlider("ctrl-specular", "val-specular", s.specularPower);
  setSlider("ctrl-ambient", "val-ambient", s.ambient);
  setSlider("ctrl-split", "val-split", s.splitX, (v) => `${Math.round(v * 100)}%`);

  document.getElementById("ctrl-shadow").checked = Boolean(s.useShadow);
  document.getElementById("ctrl-flip-y").checked = Boolean(s.flipNormalY);

  document.querySelectorAll("#light-presets button").forEach((b) => {
    b.classList.toggle("active", PRESET_MAP[b.dataset.preset] === s.preset);
  });
  btnFlash.classList.toggle("hidden", s.preset !== 3);

  document.querySelectorAll("#render-modes button").forEach((b) => {
    b.classList.toggle("active", (b.dataset.mode === "points") === Boolean(s.isPoints));
  });

  document.querySelectorAll("#reveal-modes button").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.reveal) === s.revealMode);
  });

  updateRevealBadge(s.revealMode);
  updateSplitHandleUI();
}

function updateRevealBadge(mode, customText = null) {
  if (customText) {
    revealBadge.classList.remove("hidden");
    revealBadge.querySelector(".badge-left").textContent = recorder ? "REC" : "CINEMA";
    revealRightLabel.textContent = customText;
    updateSplitHandleUI();
    return;
  }
  if (mode === 0) {
    revealBadge.classList.add("hidden");
  } else {
    revealBadge.classList.remove("hidden");
    revealBadge.querySelector(".badge-left").textContent = mode === 4 ? "四通道同屏" : "实时 3D 重打光";
    revealRightLabel.textContent = REVEAL_LABELS[mode] || "";
  }
}

async function selectArtwork(idx) {
  const art = ARTWORKS[idx];
  if (!art) return;
  currentArtworkIdx = idx;

  document.querySelectorAll(".artwork-tab").forEach((b, i) => {
    b.classList.toggle("active", i === idx);
  });
  artworkCaption.textContent = art.caption;

  const isCached = engine.artworkCache.has(art.id);
  if (!isCached) loader.classList.remove("hidden");
  try {
    await engine.bindCachedArtwork(art);
    Object.assign(engine.state, art.defaults);
    engine.state.isPoints = 0;
    engine.resetCamera();
    syncUiFromState();
  } catch (err) {
    console.error(err);
    artworkCaption.textContent = `加载失败：${err.message}`;
  } finally {
    loader.classList.add("hidden");
  }
}

async function ensureAllPreloaded() {
  const missing = ARTWORKS.filter((a) => !engine.artworkCache.has(a.id));
  if (missing.length === 0) return;
  loader.classList.remove("hidden");
  try {
    await Promise.all(missing.map((a) => engine.preloadArtwork(a)));
  } finally {
    loader.classList.add("hidden");
  }
}

// Draggable X-Ray Split Handle
let draggingSplit = false;
splitHandle.addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  draggingSplit = true;
  splitHandle.classList.add("active");
  splitHandle.setPointerCapture(e.pointerId);
});

splitHandle.addEventListener("pointermove", (e) => {
  if (!draggingSplit) return;
  const nx = Math.max(0.02, Math.min(0.98, e.clientX / Math.max(1, window.innerWidth)));
  engine.state.splitX = nx;
  syncUiFromState();
});

const endSplitDrag = () => {
  draggingSplit = false;
  splitHandle.classList.remove("active");
};
splitHandle.addEventListener("pointerup", endSplitDrag);
splitHandle.addEventListener("pointercancel", endSplitDrag);

// Desktop Pointer Interactions
let dragging = false;
let lastX = 0;
let lastY = 0;

canvas.addEventListener("pointerdown", (e) => {
  if (e.pointerType === "touch") return;
  if (e.button !== 0) return;
  if (engine.cinema.active) stopCinema();
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  canvas.classList.add("dragging");
  dockHint?.classList.add("faded");
  canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener("pointermove", (e) => {
  if (e.pointerType === "touch") return;
  const rect = canvas.getBoundingClientRect();
  const nx = (e.clientX - rect.left) / rect.width;
  const ny = (e.clientY - rect.top) / rect.height;

  if (dragging) {
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    engine.orbitDelta(dx, dy);
  } else {
    engine.setPointerLight(nx, ny);
    if (e.shiftKey && engine.state.revealMode >= 1 && engine.state.revealMode <= 3) {
      engine.state.splitX = Math.max(0.02, Math.min(0.98, nx));
      syncUiFromState();
    }
  }
});

const endDrag = () => {
  dragging = false;
  canvas.classList.remove("dragging");
};
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

// Mobile Touch Controls (1 finger = light, 2 fingers = orbit & pinch zoom)
let lastTouchDist = 0;
let lastTouchMid = null;

canvas.addEventListener("touchstart", (e) => {
  if (engine.cinema.active) stopCinema();
  if (e.touches.length === 1) {
    const t = e.touches[0];
    engine.setPointerLight(t.clientX / window.innerWidth, t.clientY / window.innerHeight);
  } else if (e.touches.length === 2) {
    const [a, b] = e.touches;
    lastTouchDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    lastTouchMid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
  }
}, { passive: true });

canvas.addEventListener("touchmove", (e) => {
  e.preventDefault();
  if (e.touches.length === 1) {
    const t = e.touches[0];
    engine.setPointerLight(t.clientX / window.innerWidth, t.clientY / window.innerHeight);
  } else if (e.touches.length === 2) {
    const [a, b] = e.touches;
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const mid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    if (lastTouchMid) {
      engine.orbitDelta((mid.x - lastTouchMid.x) * 1.4, (mid.y - lastTouchMid.y) * 1.4);
    }
    if (lastTouchDist > 0) {
      engine.zoomDelta((lastTouchDist - dist) * 4.0);
    }
    lastTouchDist = dist;
    lastTouchMid = mid;
  }
}, { passive: false });

canvas.addEventListener("touchend", () => {
  lastTouchDist = 0;
  lastTouchMid = null;
});

canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  engine.zoomDelta(e.deltaY);
}, { passive: false });

canvas.addEventListener("dblclick", () => engine.resetCamera());

// Control Bindings
document.querySelectorAll("#light-presets button").forEach((btn) => {
  btn.addEventListener("click", () => {
    engine.state.preset = PRESET_MAP[btn.dataset.preset];
    if (engine.state.preset === 3) engine.triggerLightning();
    syncUiFromState();
  });
});

document.querySelectorAll("#render-modes button").forEach((btn) => {
  btn.addEventListener("click", () => {
    engine.state.isPoints = btn.dataset.mode === "points" ? 1 : 0;
    syncUiFromState();
  });
});

document.querySelectorAll("#reveal-modes button").forEach((btn) => {
  btn.addEventListener("click", () => {
    engine.state.revealMode = Number(btn.dataset.reveal);
    syncUiFromState();
  });
});

const bindSlider = (id, prop, valId, fmt = (v) => v.toFixed(2)) => {
  const el = document.getElementById(id);
  const out = document.getElementById(valId);
  el.addEventListener("input", () => {
    const v = parseFloat(el.value);
    engine.state[prop] = v;
    out.textContent = fmt(v);
    if (prop === "splitX") updateSplitHandleUI();
  });
};

bindSlider("ctrl-depth", "depthScale", "val-depth");
bindSlider("ctrl-normal", "normalStrength", "val-normal");
bindSlider("ctrl-intensity", "lightIntensity", "val-intensity");
bindSlider("ctrl-specular", "specularPower", "val-specular");
bindSlider("ctrl-ambient", "ambient", "val-ambient");
bindSlider("ctrl-split", "splitX", "val-split", (v) => `${Math.round(v * 100)}%`);

document.getElementById("ctrl-shadow").addEventListener("change", (e) => {
  engine.state.useShadow = e.target.checked ? 1 : 0;
});

document.getElementById("ctrl-flip-y").addEventListener("change", (e) => {
  engine.state.flipNormalY = e.target.checked ? 1 : 0;
});

btnTuneToggle.addEventListener("click", () => {
  const hidden = tunePanel.classList.toggle("hidden");
  btnTuneToggle.classList.toggle("active-toggle", !hidden);
  requestAnimationFrame(syncBottomOverlaysPosition);
});

btnResetCam.addEventListener("click", () => engine.resetCamera());
btnFlash.addEventListener("click", () => engine.triggerLightning());

// Cinema Tour Modes ("single" or "reel")
async function startCinema(mode = "single", loop = true) {
  if (mode !== "single") {
    await ensureAllPreloaded();
  }
  document.body.classList.add("hud-hidden");
  cinemaExit.classList.remove("hidden");
  const recLabel = mode === "portrait" ? `竖屏短片 (${Math.round(PORTRAIT_REEL_DURATION)}s 自动保存)` : "三连大片 (21s 自动保存)";
  cinemaExitText.innerHTML = recorder
    ? `正在录制 60 FPS ${recLabel} · 点击此处或按 <kbd>Esc</kbd> 提前结束`
    : `${mode === "reel" ? "三连大片混剪播放中" : "单件运镜播放中"} · 点击此处或按 <kbd>Space</kbd> / <kbd>Esc</kbd> 退出`;

  engine.startCinemaTour({
    mode,
    loop,
    artworks: ARTWORKS,
    onPhaseChange: (label) => updateRevealBadge(1, label),
    onArtworkSwitch: (idx) => {
      document.querySelectorAll(".artwork-tab").forEach((b, i) => {
        b.classList.toggle("active", i === idx);
      });
    },
    onEnd: () => {
      if (recorder && recorder.state === "recording") {
        stopRecording();
      }
      document.body.classList.remove("hud-hidden");
      cinemaExit.classList.add("hidden");
      selectArtwork(currentArtworkIdx);
    },
  });
  updateSplitHandleUI();
}

function stopCinema() {
  engine.stopCinemaTour();
}

cinemaExit.addEventListener("click", () => stopCinema());
btnCinema.addEventListener("click", () => {
  if (engine.cinema.active) stopCinema();
  else startCinema("single", true);
});
btnReel.addEventListener("click", () => {
  if (engine.cinema.active) stopCinema();
  else startCinema("reel", true);
});

// Built-in 60 FPS Canvas Video Recorder
function pickSupportedMime() {
  const candidates = [
    "video/mp4;codecs=avc1.42E01E",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  for (const m of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

function restoreRenderSize() {
  engine.setRenderSize(null);
  document.body.classList.remove("recording-fixed");
}

async function startRecording() {
  if (typeof MediaRecorder === "undefined" || !canvas.captureStream) {
    alert("当前浏览器不支持 Canvas 直接录制，请使用 Chrome / Edge 或系统录屏。");
    return;
  }
  if (recordStarting) return;
  recordStarting = true;
  try {
    await ensureAllPreloaded();
    // Record a fixed 1080p frame whatever the window size or DPR (the preview letterboxes)
    engine.setRenderSize(PORTRAIT_REEL ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 });
    document.body.classList.add("recording-fixed");
    beginRecorder();
  } catch (err) {
    // A failed start must not leave the canvas stuck at the fixed recording size
    console.error("Recording failed to start", err);
    restoreRenderSize();
    recorder = null;
    return;
  } finally {
    recordStarting = false;
  }
  await startCinema(PORTRAIT_REEL ? "portrait" : "reel", false);
}

function beginRecorder() {
  const mimeType = pickSupportedMime();
  const stream = canvas.captureStream(60);
  recordedChunks = [];
  recorder = new MediaRecorder(stream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: 14_000_000,
  });

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) recordedChunks.push(e.data);
  };
  recorder.onstop = () => {
    restoreRenderSize();
    clearInterval(recordTimer);
    recordTimer = null;
    btnRecord.classList.remove("recording");
    btnRecord.querySelector(".label").textContent = "录制";
    const ext = mimeType.includes("mp4") ? "mp4" : "webm";
    const blob = new Blob(recordedChunks, { type: mimeType || "video/webm" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `lantern-3d-showcase-${Date.now()}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    recorder = null;
  };

  recorder.start(250);
  recordStartTs = Date.now();
  btnRecord.classList.add("recording");
  recordTimer = setInterval(() => {
    const sec = Math.floor((Date.now() - recordStartTs) / 1000);
    btnRecord.querySelector(".label").textContent = `${String(sec).padStart(2, "0")}s`;
  }, 300);
}

function stopRecording() {
  if (recorder && recorder.state === "recording") {
    recorder.stop();
  }
}

btnRecord.addEventListener("click", () => {
  if (recorder && recorder.state === "recording") {
    stopCinema();
    stopRecording();
  } else {
    startRecording();
  }
});

btnHideHud.addEventListener("click", () => {
  document.body.classList.toggle("hud-hidden");
});

// Keyboard Shortcuts (1-3 artworks, arrows fine-orbit, R reset, Space cinema, H hide UI)
window.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (e.key === "1") selectArtwork(0);
  else if (e.key === "2") selectArtwork(1);
  else if (e.key === "3") selectArtwork(2);
  else if (e.key === "ArrowLeft") engine.orbitDelta(28, 0);
  else if (e.key === "ArrowRight") engine.orbitDelta(-28, 0);
  else if (e.key === "ArrowUp") engine.orbitDelta(0, 22);
  else if (e.key === "ArrowDown") engine.orbitDelta(0, -22);
  else if (e.key === "h" || e.key === "H") {
    if (!engine.cinema.active) document.body.classList.toggle("hud-hidden");
  } else if (e.key === "r" || e.key === "R") {
    engine.resetCamera();
  } else if (e.code === "Space") {
    e.preventDefault();
    if (engine.cinema.active) stopCinema();
    else startCinema("single", true);
  } else if (e.key === "Escape") {
    if (engine.cinema.active) stopCinema();
    else document.body.classList.remove("hud-hidden");
  }
});

// Custom Upload / Compare Dialog
const uploadDialog = document.getElementById("upload-dialog");
const pendingUploads = { color: null, depth: null, normal: null };

btnUpload.addEventListener("click", () => uploadDialog.showModal());

["color", "depth", "normal"].forEach((slot) => {
  const input = document.getElementById(`file-${slot}`);
  const status = document.getElementById(`status-${slot}`);
  const zone = input.closest(".drop-zone");

  const handleFile = (file) => {
    if (!file) return;
    if (pendingUploads[slot]) URL.revokeObjectURL(pendingUploads[slot]);
    pendingUploads[slot] = URL.createObjectURL(file);
    status.textContent = file.name;
  };

  input.addEventListener("change", () => handleFile(input.files[0]));
  zone.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("drag-over");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("drag-over");
    handleFile(e.dataTransfer.files[0]);
  });
});

document.getElementById("btn-apply-upload").addEventListener("click", async () => {
  if (!pendingUploads.color && !pendingUploads.depth && !pendingUploads.normal) {
    uploadDialog.close();
    return;
  }
  loader.classList.remove("hidden");
  try {
    await engine.loadCustomImages({
      color: pendingUploads.color,
      depth: pendingUploads.depth,
      normal: pendingUploads.normal,
    });
    artworkCaption.textContent = "自定义对比资产 · 实时 3D 重打光预览中";
    uploadDialog.close();
  } finally {
    loader.classList.add("hidden");
  }
});

// Boot: load hero artwork immediately, then silently warm-cache the other 2 WebP sets
engine.start();
selectArtwork(0).then(() => {
  requestAnimationFrame(syncBottomOverlaysPosition);
  ARTWORKS.slice(1).forEach((art) => {
    engine.preloadArtwork(art).catch(() => {});
  });
});
