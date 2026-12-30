import { detectCapabilities } from "./capabilities.js";
import { PresetStore } from "./presets.js";
import { decodeTo16kMono, drawMiniWaveform } from "./audio-utils.js";
import { drawKaraokeFrame, exportKaraokeVideo, isRTLText } from "./exporter.js";

const $ = (id) => document.getElementById(id);

const presetStore = new PresetStore();
let caps = null;
let whisperWorker = null;
let exportAbort = null;

const state = {
  mediaFile: null,
  mediaUrl: null,
  isVideo: false,
  duration: 0,
  videoWidth: 0,
  videoHeight: 0,
  pcm16k: null,
  detectedLanguage: "en",
  lines: [],
  rafId: null,
  exportUrl: null,
  settings: {
    aspect_ratio: "16:9",
    video_bg_mode: "solid",
    fit_mode: "crop",
    dark_opacity: 0.45,
    bg_color: "#000000",
    upcoming_color: "#FFFFFF",
    current_color: "#FFD60A",
    sung_color: "#FFD60A",
    outline_color: "#000000",
    outline_width: 3.5,
    shadow_depth: 2.0,
    font_family: "Inter",
    font_size: 76,
    bold: true,
    text_align: "center",
    vertical_position: "middle",
    margin_v: 90,
    line_spacing: 1.35,
    highlight_mode: "word",
    fps_mode: "30",
    fps: 30,
  },
};

function fmtTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const r = (s % 60).toFixed(1).padStart(4, "0");
  return `${m}:${r}`;
}

function setStatus(el, msg, type = "") {
  el.textContent = msg;
  el.className = "status-msg" + (type ? " " + type : "");
  el.classList.remove("hidden");
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function getPreviewDimensions() {
  if (state.settings.aspect_ratio === "original" && state.isVideo && state.videoWidth && state.videoHeight) {
    const scale = Math.min(960 / state.videoWidth, 540 / state.videoHeight, 1);
    return [Math.round(state.videoWidth * scale), Math.round(state.videoHeight * scale)];
  }
  return state.settings.aspect_ratio === "9:16" ? [405, 720] : [960, 540];
}

function getExportDimensions() {
  const low = $("lowResourceMode").checked;
  if (state.settings.aspect_ratio === "original" && state.isVideo && state.videoWidth && state.videoHeight) {
    const maxDim = low ? 1280 : 1920;
    const scale = Math.min(maxDim / Math.max(state.videoWidth, state.videoHeight), 1);
    const w = Math.round((state.videoWidth * scale) / 2) * 2;
    const h = Math.round((state.videoHeight * scale) / 2) * 2;
    return [Math.max(2, w), Math.max(2, h)];
  }
  if (state.settings.aspect_ratio === "9:16") return low ? [720, 1280] : [1080, 1920];
  return low ? [1280, 720] : [1920, 1080];
}

function renderPreviewFrame() {
  const canvas = $("previewCanvas");
  const [cw, ch] = getPreviewDimensions();
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext("2d");
  const t = $("audioPlayer").currentTime || 0;
  drawKaraokeFrame(
    ctx, cw, ch, t,
    state.lines, state.detectedLanguage, state.settings,
    state.isVideo ? $("videoPlayer") : null
  );
  $("previewLangBadge").textContent = (state.detectedLanguage || "en").toUpperCase();
}

function tick() {
  const audio = $("audioPlayer");
  const video = $("videoPlayer");
  $("currentTime").textContent = fmtTime(audio.currentTime);
  if (!$("seekBar").matches(":active")) $("seekBar").value = audio.currentTime;
  if (state.isVideo && Math.abs(video.currentTime - audio.currentTime) > 0.15) {
    video.currentTime = Math.min(audio.currentTime, video.duration || audio.currentTime);
  }
  renderPreviewFrame();
  if (!audio.paused && !audio.ended) {
    state.rafId = requestAnimationFrame(tick);
  }
}

async function initCapabilities() {
  caps = await detectCapabilities();
  const pG = $("pillWebGPU");
  pG.textContent = caps.webGPU ? "WebGPU Ready" : "WASM CPU";
  pG.classList.add(caps.webGPU ? "ok" : "warn");

  const pWC = $("pillWebCodecs");
  pWC.textContent = caps.webCodecs ? "WebCodecs" : "No WebCodecs";
  pWC.classList.add(caps.webCodecs ? "ok" : "warn");

  const pEx = $("pillExport");
  pEx.textContent = caps.bestExportMime ? `Export: ${caps.bestExportExt.toUpperCase()}` : "Export N/A";
  pEx.classList.add(caps.bestExportExt === "mp4" ? "ok" : "warn");

  const pRam = $("pillRAM");
  pRam.textContent = caps.deviceMemoryGB ? `RAM ~${caps.deviceMemoryGB} GB` : "RAM Unknown";
  if (caps.recommendLowResource) {
    $("lowResourceMode").checked = true;
    $("modelSelect").value = "Xenova/whisper-tiny";
  }

  if (caps.webGPU) {
    const opt = document.createElement("option");
    opt.value = "webgpu";
    opt.textContent = "WebGPU (GPU accelerated)";
    $("deviceSelect").prepend(opt);
    $("deviceSelect").value = "webgpu";
  }

  if (caps.bestExportExt === "mp4") {
    $("exportBtn").textContent = "Export Karaoke MP4";
  } else if (caps.bestExportExt === "webm") {
    $("exportBtn").textContent = "Export Karaoke WebM (MP4 unsupported in this browser)";
  } else {
    $("exportBtn").textContent = "MediaRecorder Unavailable";
  }
}

function refreshPresetsUI(selectName = null) {
  const all = presetStore.getAll();
  const names = Object.keys(all);
  const sel = $("presetSelect");
  sel.innerHTML = "";
  for (const n of names) {
    const opt = document.createElement("option");
    opt.value = n;
    opt.textContent = presetStore.isBuiltin(n) ? n : `★ ${n}`;
    sel.appendChild(opt);
  }
  $("presetCountBadge").textContent = String(names.length);
  const target = selectName && all[selectName]
    ? selectName
    : (presetStore.lastUsed && all[presetStore.lastUsed] ? presetStore.lastUsed : names[0]);
  if (target) {
    sel.value = target;
    $("presetDesc").textContent = all[target]?.description || "";
  }
}

function applyPreset(name) {
  const p = presetStore.get(name);
  if (!p) return;
  const s = state.settings;
  s.aspect_ratio = (p.aspect_ratio === "original" && !state.isVideo) ? "16:9" : (p.aspect_ratio || s.aspect_ratio);
  s.video_bg_mode = state.isVideo ? (p.video_bg_mode || "original") : "solid";
  s.fit_mode = p.fit_mode || s.fit_mode;
  s.dark_opacity = p.dark_opacity ?? s.dark_opacity;
  s.bg_color = p.bg_color || s.bg_color;
  s.upcoming_color = p.upcoming_color || s.upcoming_color;
  s.current_color = p.current_color || p.sung_color || s.current_color;
  s.sung_color = p.sung_color || s.sung_color;
  s.outline_color = p.outline_color || s.outline_color;
  s.outline_width = p.outline_width ?? s.outline_width;
  s.shadow_depth = p.shadow_depth ?? s.shadow_depth;
  s.font_size = p.font_size || s.font_size;
  s.bold = p.bold !== undefined ? !!p.bold : s.bold;
  s.text_align = p.text_align || s.text_align;
  s.vertical_position = p.vertical_position || s.vertical_position;
  s.line_spacing = p.line_spacing ?? s.line_spacing;
  // Map local Windows fonts smoothly to web fonts in browser
  let font = p.font_family || s.font_family;
  if (state.detectedLanguage === "ur") font = "Noto Nastaliq Urdu";
  else if (state.detectedLanguage === "hi") font = "Noto Sans Devanagari";
  else if (font === "Arial") font = "Inter";
  s.font_family = font;

  // Sync controls
  document.querySelectorAll("#aspectGroup .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.aspect === s.aspect_ratio));
  $("videoBgMode").value = s.video_bg_mode;
  $("fitMode").value = s.fit_mode;
  $("darkOpacity").value = s.dark_opacity;
  $("darkOpacityVal").textContent = `${Math.round(s.dark_opacity * 100)}%`;
  $("bgCustomColor").value = s.bg_color;
  $("upcomingColor").value = s.upcoming_color;
  $("upcomingHex").textContent = s.upcoming_color.toUpperCase();
  $("currentColor").value = s.current_color;
  $("currentHex").textContent = s.current_color.toUpperCase();
  $("sungColor").value = s.sung_color;
  $("sungHex").textContent = s.sung_color.toUpperCase();
  if ([...$("fontFamily").options].some((o) => o.value === font)) $("fontFamily").value = font;
  $("fontSize").value = s.font_size;
  $("fontBold").value = String(s.bold);
  $("textAlign").value = s.text_align;
  $("verticalPos").value = s.vertical_position;
  $("lineSpacing").value = s.line_spacing;
  $("outlineWidth").value = s.outline_width;
  $("shadowDepth").value = s.shadow_depth;
  $("presetDesc").textContent = p.description || "";
  $("solidBgBox").classList.toggle("hidden", state.isVideo && s.video_bg_mode !== "solid");
  presetStore.setLastUsed(name);
  renderPreviewFrame();
  setStatus($("presetStatus"), `Applied preset: ${name}`, "ok");
}

function renderLinesEditor() {
  const el = $("linesEditor");
  if (!state.lines.length) {
    el.innerHTML = `<p class="empty-note">Upload audio/video &amp; transcribe — or click "+ Add Line" to test karaoke right away.</p>`;
    return;
  }
  el.innerHTML = "";
  state.lines.forEach((line, idx) => {
    const row = document.createElement("div");
    row.className = "line-row";
    const t = document.createElement("span");
    t.className = "line-time";
    t.textContent = fmtTime(line.start);
    t.onclick = () => { $("audioPlayer").currentTime = line.start; renderPreviewFrame(); };

    const inp = document.createElement("input");
    inp.value = line.text;
    if (isRTLText(line.text, state.detectedLanguage)) inp.classList.add("rtl");
    inp.onchange = () => {
      line.text = inp.value.trim();
      const toks = line.text.split(/\s+/).filter(Boolean);
      const dur = Math.max(0.2, line.end - line.start);
      const step = dur / Math.max(1, toks.length);
      line.words = toks.map((tok, i) => ({
        id: i, word: tok,
        start: Number((line.start + i * step).toFixed(3)),
        end: Number((line.start + (i + 1) * step).toFixed(3)),
      }));
      renderWordsEditor();
      renderPreviewFrame();
    };

    const del = document.createElement("button");
    del.className = "btn btn-sm";
    del.textContent = "✕";
    del.onclick = () => { state.lines.splice(idx, 1); renderLinesEditor(); renderWordsEditor(); renderPreviewFrame(); };
    row.append(t, inp, del);
    el.appendChild(row);
  });
}

function renderWordsEditor() {
  const tbody = $("wordsEditorBody");
  const flat = [];
  state.lines.forEach((line) => (line.words || []).forEach((w) => flat.push({ line, w })));
  if (!flat.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty-note">No words yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = "";
  flat.forEach(({ line, w }, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${i + 1}</td>
      <td><input type="text" class="wt" value="${escapeHtml(w.word)}" dir="${isRTLText(w.word, state.detectedLanguage) ? "rtl" : "ltr"}" /></td>
      <td><input type="number" class="ws" step="0.05" value="${Number(w.start).toFixed(2)}" /></td>
      <td><input type="number" class="we" step="0.05" value="${Number(w.end).toFixed(2)}" /></td>
      <td><button type="button" class="btn btn-sm seek">▶</button></td>
    `;
    tr.querySelector(".wt").onchange = (e) => { w.word = e.target.value.trim(); line.text = line.words.map((x) => x.word).join(" "); renderLinesEditor(); renderPreviewFrame(); };
    tr.querySelector(".ws").onchange = (e) => { w.start = Math.max(0, Number(e.target.value) || 0); renderPreviewFrame(); };
    tr.querySelector(".we").onchange = (e) => { w.end = Math.max(w.start + 0.05, Number(e.target.value) || 0.1); renderPreviewFrame(); };
    tr.querySelector(".seek").onclick = () => { $("audioPlayer").currentTime = w.start; renderPreviewFrame(); };
    tbody.appendChild(tr);
  });
}

async function handleFile(file) {
  if (!file) return;
  // Clean previous object URL to free RAM
  if (state.mediaUrl) URL.revokeObjectURL(state.mediaUrl);
  state.pcm16k = null;
  state.mediaFile = file;
  state.mediaUrl = URL.createObjectURL(file);
  state.isVideo = file.type.startsWith("video/") || /\.(mp4|mkv|mov|avi|webm)$/i.test(file.name);

  $("fileName").textContent = file.name;
  $("fileInfo").classList.remove("hidden");
  $("mediaTypeBadge").textContent = state.isVideo ? "VIDEO" : "AUDIO";
  $("mediaTypeBadge").classList.remove("hidden");
  $("videoOptionsBox").classList.toggle("hidden", !state.isVideo);
  $("aspectOriginalBtn").classList.toggle("hidden", !state.isVideo);

  const audio = $("audioPlayer");
  const video = $("videoPlayer");
  audio.src = state.mediaUrl;
  if (state.isVideo) {
    video.src = state.mediaUrl;
    state.settings.video_bg_mode = "original";
    $("videoBgMode").value = "original";
    state.settings.aspect_ratio = "original";
    video.onloadedmetadata = () => {
      state.videoWidth = video.videoWidth;
      state.videoHeight = video.videoHeight;
      $("origResLabel").textContent = `${video.videoWidth}×${video.videoHeight}`;
      document.querySelectorAll("#aspectGroup .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.aspect === "original"));
      renderPreviewFrame();
    };
  } else {
    video.src = "";
    state.settings.video_bg_mode = "solid";
  }

  audio.onloadedmetadata = () => {
    state.duration = audio.duration || 0;
    $("seekBar").max = state.duration || 100;
    $("totalTime").textContent = fmtTime(state.duration);
    $("fileMeta").textContent = `${fmtTime(state.duration)} • ${(file.size / 1024 / 1024).toFixed(2)} MB`;
    $("transcribeBtn").disabled = false;
    $("exportBtn").disabled = !caps?.bestExportMime || !state.lines.length;
    renderPreviewFrame();
  };

  $("solidBgBox").classList.toggle("hidden", state.isVideo && state.settings.video_bg_mode !== "solid");

  // Decode audio locally for waveform visualizer (and cached for Whisper)
  try {
    const decoded = await decodeTo16kMono(file, (m) => setStatus($("transcribeStatus"), m));
    state.pcm16k = decoded.pcm;
    $("waveformCanvas").classList.remove("hidden");
    drawMiniWaveform($("waveformCanvas"), decoded.pcm);
    $("transcribeStatus").classList.add("hidden");
  } catch (err) {
    setStatus($("transcribeStatus"), `Audio decode note: ${err.message}`, "err");
  }
}

async function runTranscribe() {
  if (!state.mediaFile) return;
  $("transcribeBtn").disabled = true;
  $("cancelTranscribeBtn").classList.remove("hidden");
  $("trProgressWrap").classList.remove("hidden");
  $("trProgressFill").style.width = "5%";

  try {
    if (!state.pcm16k) {
      const dec = await decodeTo16kMono(state.mediaFile, (m) => setStatus($("transcribeStatus"), m));
      state.pcm16k = dec.pcm;
    }

    if (whisperWorker) whisperWorker.terminate();
    whisperWorker = new Worker("./whisper-worker.js", { type: "module" });

    whisperWorker.onmessage = (e) => {
      const { type, message, progress, result } = e.data || {};
      if (type === "status") {
        setStatus($("transcribeStatus"), message);
      } else if (type === "progress") {
        $("trProgressFill").style.width = `${progress}%`;
        setStatus($("transcribeStatus"), message);
      } else if (type === "done") {
        state.lines = result.lines || [];
        state.detectedLanguage = result.language || "en";
        if (state.detectedLanguage === "ur") { state.settings.font_family = "Noto Nastaliq Urdu"; $("fontFamily").value = "Noto Nastaliq Urdu"; }
        else if (state.detectedLanguage === "hi") { state.settings.font_family = "Noto Sans Devanagari"; $("fontFamily").value = "Noto Sans Devanagari"; }
        renderLinesEditor();
        renderWordsEditor();
        renderPreviewFrame();
        $("trProgressFill").style.width = "100%";
        $("transcribeBtn").disabled = false;
        $("cancelTranscribeBtn").classList.add("hidden");
        $("exportBtn").disabled = !caps?.bestExportMime || !state.lines.length;
        setStatus($("transcribeStatus"), `Done! ${result.words.length} words (${result.modelUsed}, ${result.deviceUsed.toUpperCase()}).`, "ok");
      } else if (type === "error") {
        $("transcribeBtn").disabled = false;
        $("cancelTranscribeBtn").classList.add("hidden");
        setStatus($("transcribeStatus"), `Transcription error: ${message}`, "err");
      }
    };

    whisperWorker.postMessage({
      type: "transcribe",
      payload: {
        audioData: state.pcm16k,
        modelId: $("modelSelect").value,
        language: $("languageSelect").value,
        device: $("deviceSelect").value,
        maxWordsPerLine: Number($("wordsPerLine").value) || 6,
      },
    });
  } catch (err) {
    $("transcribeBtn").disabled = false;
    $("cancelTranscribeBtn").classList.add("hidden");
    setStatus($("transcribeStatus"), `Error: ${err.message}`, "err");
  }
}

async function runExport() {
  if (!state.mediaUrl || !state.lines.length || !caps?.bestExportMime) return;
  const [w, h] = getExportDimensions();
  const fps = $("lowResourceMode").checked ? 24 : 30;

  $("exportBtn").disabled = true;
  $("cancelExportBtn").classList.remove("hidden");
  $("exportProgressWrap").classList.remove("hidden");
  $("finalVideoWrap").classList.add("hidden");
  $("exportProgressFill").style.width = "0%";
  setStatus($("exportStatus"), `Rendering ${w}×${h} @ ${fps} FPS (${caps.bestExportExt.toUpperCase()}) in real time...`);

  exportAbort = new AbortController();
  try {
    const out = await exportKaraokeVideo({
      mediaUrl: state.mediaUrl,
      isVideo: state.isVideo,
      videoSourceEl: $("videoPlayer"),
      duration: state.duration,
      lines: state.lines,
      language: state.detectedLanguage,
      settings: state.settings,
      width: w,
      height: h,
      fps,
      mimeType: caps.bestExportMime,
      ext: caps.bestExportExt,
      signal: exportAbort.signal,
      onProgress: (pct, eta) => {
        $("exportProgressFill").style.width = `${pct.toFixed(1)}%`;
        $("exportProgressText").textContent = `${pct.toFixed(0)}%`;
        $("exportEta").textContent = eta != null ? `ETA ~${Math.ceil(eta)}s` : "";
      },
    });

    if (state.exportUrl) URL.revokeObjectURL(state.exportUrl);
    state.exportUrl = URL.createObjectURL(out.blob);
    const fname = `karaoke_${w}x${h}.${out.ext}`;
    $("finalVideo").src = state.exportUrl;
    $("downloadLink").href = state.exportUrl;
    $("downloadLink").download = fname;
    $("downloadLink").textContent = `Download ${fname} (${(out.blob.size / 1024 / 1024).toFixed(2)} MB)`;
    $("finalVideoWrap").classList.remove("hidden");
    setStatus($("exportStatus"), `Export complete! (${out.mimeType || out.ext.toUpperCase()})`, "ok");
  } catch (err) {
    setStatus($("exportStatus"), err.message, err.message.includes("cancelled") ? "" : "err");
  } finally {
    $("exportBtn").disabled = false;
    $("cancelExportBtn").classList.add("hidden");
  }
}

function bindEvents() {
  const dz = $("dropzone");
  const inp = $("mediaInput");
  $("browseBtn").onclick = (e) => { e.stopPropagation(); inp.click(); };
  dz.onclick = () => inp.click();
  inp.onchange = (e) => handleFile(e.target.files[0]);
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("drag"); };
  dz.ondragleave = () => dz.classList.remove("drag");
  dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("drag"); if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); };

  $("transcribeBtn").onclick = runTranscribe;
  $("cancelTranscribeBtn").onclick = () => {
    if (whisperWorker) { whisperWorker.terminate(); whisperWorker = null; }
    $("transcribeBtn").disabled = false;
    $("cancelTranscribeBtn").classList.add("hidden");
    setStatus($("transcribeStatus"), "Transcription cancelled.");
  };

  $("languageSelect").onchange = (e) => {
    if (e.target.value !== "auto") {
      state.detectedLanguage = e.target.value;
      if (e.target.value === "ur") { state.settings.font_family = "Noto Nastaliq Urdu"; $("fontFamily").value = "Noto Nastaliq Urdu"; }
      else if (e.target.value === "hi") { state.settings.font_family = "Noto Sans Devanagari"; $("fontFamily").value = "Noto Sans Devanagari"; }
      renderPreviewFrame();
    }
  };

  // Preset controls
  $("presetSelect").onchange = (e) => { $("presetDesc").textContent = presetStore.get(e.target.value)?.description || ""; };
  $("applyPresetBtn").onclick = () => applyPreset($("presetSelect").value);
  $("savePresetBtn").onclick = () => {
    const name = prompt("Name for the new custom preset:");
    if (!name || !name.trim()) return;
    if (presetStore.get(name.trim()) && !confirm(`Overwrite existing preset "${name.trim()}"?`)) return;
    const desc = prompt("Short description (optional):", "") || "";
    const saved = presetStore.save(name.trim(), state.settings, desc);
    refreshPresetsUI(saved);
    setStatus($("presetStatus"), `Saved locally: ${saved}`, "ok");
  };
  $("dupPresetBtn").onclick = () => {
    const src = $("presetSelect").value;
    const newName = prompt(`Duplicate "${src}" as:`, `${src} Copy`);
    if (!newName || !newName.trim()) return;
    const saved = presetStore.duplicate(src, newName.trim());
    refreshPresetsUI(saved);
    setStatus($("presetStatus"), `Duplicated as: ${saved}`, "ok");
  };
  $("delPresetBtn").onclick = () => {
    const name = $("presetSelect").value;
    if (presetStore.isBuiltin(name)) {
      setStatus($("presetStatus"), "Built-in presets cannot be deleted. Duplicate it to customize.", "err");
      return;
    }
    if (!confirm(`Delete custom preset "${name}"?`)) return;
    presetStore.delete(name);
    refreshPresetsUI();
    setStatus($("presetStatus"), `Deleted: ${name}`, "ok");
  };
  $("exportPresetsBtn").onclick = () => {
    const blob = new Blob([presetStore.exportJSON(false)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "karaoke_presets.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("importPresetsBtn").onclick = () => $("importPresetsInput").click();
  $("importPresetsInput").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const count = presetStore.importJSON(await f.text());
      refreshPresetsUI();
      setStatus($("presetStatus"), `Imported ${count} preset(s)!`, "ok");
    } catch (err) {
      setStatus($("presetStatus"), `Import failed: ${err.message}`, "err");
    }
    e.target.value = "";
  };

  // Aspect & background
  document.querySelectorAll("#aspectGroup .seg-btn").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll("#aspectGroup .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.settings.aspect_ratio = btn.dataset.aspect;
      renderPreviewFrame();
    };
  });
  $("videoBgMode").onchange = (e) => {
    state.settings.video_bg_mode = e.target.value;
    $("solidBgBox").classList.toggle("hidden", state.isVideo && e.target.value !== "solid");
    renderPreviewFrame();
  };
  $("fitMode").onchange = (e) => { state.settings.fit_mode = e.target.value; renderPreviewFrame(); };
  $("darkOpacity").oninput = (e) => {
    state.settings.dark_opacity = Number(e.target.value);
    $("darkOpacityVal").textContent = `${Math.round(state.settings.dark_opacity * 100)}%`;
    renderPreviewFrame();
  };
  document.querySelectorAll("#bgSwatches .swatch").forEach((sw) => {
    sw.onclick = () => {
      document.querySelectorAll("#bgSwatches .swatch").forEach((s) => s.classList.remove("active"));
      sw.classList.add("active");
      state.settings.bg_color = sw.dataset.color;
      $("bgCustomColor").value = sw.dataset.color;
      renderPreviewFrame();
    };
  });
  $("bgCustomColor").oninput = (e) => { state.settings.bg_color = e.target.value; renderPreviewFrame(); };

  // Colors & text
  $("upcomingColor").oninput = (e) => { state.settings.upcoming_color = e.target.value; $("upcomingHex").textContent = e.target.value.toUpperCase(); renderPreviewFrame(); };
  $("currentColor").oninput = (e) => { state.settings.current_color = e.target.value; $("currentHex").textContent = e.target.value.toUpperCase(); renderPreviewFrame(); };
  $("sungColor").oninput = (e) => { state.settings.sung_color = e.target.value; $("sungHex").textContent = e.target.value.toUpperCase(); renderPreviewFrame(); };
  $("fontFamily").onchange = (e) => { state.settings.font_family = e.target.value; renderPreviewFrame(); };
  $("fontSize").oninput = (e) => { state.settings.font_size = Number(e.target.value) || 76; renderPreviewFrame(); };
  $("fontBold").onchange = (e) => { state.settings.bold = e.target.value === "true"; renderPreviewFrame(); };
  $("textAlign").onchange = (e) => { state.settings.text_align = e.target.value; renderPreviewFrame(); };
  $("verticalPos").onchange = (e) => { state.settings.vertical_position = e.target.value; renderPreviewFrame(); };
  $("lineSpacing").oninput = (e) => { state.settings.line_spacing = Number(e.target.value) || 1.35; renderPreviewFrame(); };
  $("outlineWidth").oninput = (e) => { state.settings.outline_width = Number(e.target.value) || 0; renderPreviewFrame(); };
  $("shadowDepth").oninput = (e) => { state.settings.shadow_depth = Number(e.target.value) || 0; renderPreviewFrame(); };

  // Transport
  const audio = $("audioPlayer");
  const video = $("videoPlayer");
  $("playPauseBtn").onclick = () => { if (!audio.src) return; if (audio.paused) audio.play(); else audio.pause(); };
  audio.onplay = () => {
    $("playPauseBtn").textContent = "❚❚";
    if (state.isVideo && video.src) { video.currentTime = audio.currentTime; video.play().catch(() => {}); }
    tick();
  };
  audio.onpause = () => { $("playPauseBtn").textContent = "▶"; video.pause(); cancelAnimationFrame(state.rafId); renderPreviewFrame(); };
  audio.onended = () => { $("playPauseBtn").textContent = "▶"; video.pause(); cancelAnimationFrame(state.rafId); };
  $("seekBar").oninput = (e) => {
    audio.currentTime = Number(e.target.value);
    if (state.isVideo && video.src) video.currentTime = audio.currentTime;
    $("currentTime").textContent = fmtTime(audio.currentTime);
    renderPreviewFrame();
  };

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(btn.dataset.tab).classList.add("active");
    };
  });

  // Add sample Urdu/Hindi/English line
  $("addLineBtn").onclick = () => {
    const start = state.lines.length ? Number((state.lines[state.lines.length - 1].end + 0.4).toFixed(2)) : 0;
    const end = start + 3.0;
    const sample = state.detectedLanguage === "ur" ? "دل کی بات زبان پر" : (state.detectedLanguage === "hi" ? "दिल की बात जुबान पर" : "Sing along with every word");
    const toks = sample.split(" ");
    const step = (end - start) / toks.length;
    state.lines.push({
      id: state.lines.length, start, end, text: sample,
      words: toks.map((w, i) => ({ id: i, word: w, start: Number((start + i * step).toFixed(2)), end: Number((start + (i + 1) * step).toFixed(2)) })),
    });
    renderLinesEditor();
    renderWordsEditor();
    renderPreviewFrame();
    if (state.mediaUrl && caps?.bestExportMime) $("exportBtn").disabled = false;
  };

  $("exportBtn").onclick = runExport;
  $("cancelExportBtn").onclick = () => { if (exportAbort) exportAbort.abort(); };
}

(async () => {
  bindEvents();
  await initCapabilities();
  await presetStore.init();
  refreshPresetsUI();
  renderPreviewFrame();
})();
