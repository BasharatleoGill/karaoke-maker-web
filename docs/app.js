import { detectCapabilities } from "./capabilities.js";
import { PresetStore } from "./presets.js";
import { decodeTo16kMono, drawMiniWaveform } from "./audio-utils.js";
import { drawKaraokeFrame, exportKaraokeVideo, isRTLText } from "./exporter.js";

const $ = (id) => document.getElementById(id);
const PROJECT_STORAGE_KEY = "karaoke_studio_project_v2";

const presetStore = new PresetStore();
let caps = null;
let whisperWorker = null;
let exportAbort = null;
let waveformCanvasCache = null;

const state = {
  projectName: "Untitled Karaoke Project",
  mediaItems: [],         // { id, name, type, url, file, duration, width, height }
  activeMediaId: null,
  activeVideoId: null,
  duration: 12,           // fallback timeline duration when no media loaded yet
  currentTime: 0,
  isPlaying: false,
  detectedLanguage: "en",
  lines: [],              // [{ id, start, end, text, words: [{id,word,start,end}] }]
  selectedLineId: null,
  activePreset: null,
  zoom: 80,               // px per second
  snap: true,
  pcm16k: null,
  muted: false,
  volume: 1,
  previewQuality: "full",
  previewZoom: "fit",
  captionMode: "word",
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
  undoStack: [],
  redoStack: [],
  rafId: null,
};

function fmtTC(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  const cs = Math.floor((s - Math.floor(s)) * 100);
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function fmtShort(sec) {
  const s = Math.max(0, Number(sec) || 0);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
}

function setStatus(el, msg, type = "") {
  if (!el) return;
  el.textContent = msg;
  el.className = "status-note" + (type ? " " + type : "");
  el.classList.remove("hidden");
}

function cloneLines(lines) {
  return JSON.parse(JSON.stringify(lines));
}

function pushUndo() {
  state.undoStack.push(cloneLines(state.lines));
  if (state.undoStack.length > 40) state.undoStack.shift();
  state.redoStack = [];
  updateUndoButtons();
}

function updateUndoButtons() {
  $("undoBtn").disabled = state.undoStack.length === 0;
  $("redoBtn").disabled = state.redoStack.length === 0;
}

function undo() {
  if (!state.undoStack.length) return;
  state.redoStack.push(cloneLines(state.lines));
  state.lines = state.undoStack.pop();
  updateUndoButtons();
  refreshAllViews();
}

function redo() {
  if (!state.redoStack.length) return;
  state.undoStack.push(cloneLines(state.lines));
  state.lines = state.redoStack.pop();
  updateUndoButtons();
  refreshAllViews();
}

function saveProjectLocal() {
  try {
    localStorage.setItem(PROJECT_STORAGE_KEY, JSON.stringify({
      projectName: state.projectName,
      detectedLanguage: state.detectedLanguage,
      lines: state.lines,
      settings: state.settings,
      activePreset: state.activePreset,
    }));
    $("saveStatus").textContent = "Saved locally";
    setTimeout(() => { $("saveStatus").textContent = "Saved"; }, 1200);
  } catch (_) {}
}

function loadProjectLocal() {
  try {
    const raw = localStorage.getItem(PROJECT_STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data.projectName) { state.projectName = data.projectName; $("projectName").value = data.projectName; }
    if (data.detectedLanguage) state.detectedLanguage = data.detectedLanguage;
    if (Array.isArray(data.lines) && data.lines.length) state.lines = data.lines;
    if (data.settings) Object.assign(state.settings, data.settings);
    if (data.activePreset) state.activePreset = data.activePreset;
  } catch (_) {}
}

function recalcDuration() {
  let maxEnd = 0;
  for (const m of state.mediaItems) maxEnd = Math.max(maxEnd, m.duration || 0);
  for (const l of state.lines) maxEnd = Math.max(maxEnd, l.end || 0);
  state.duration = Math.max(8, maxEnd + 1);
}

function getPreviewDimensions() {
  const qScale = state.previewQuality === "low" ? 0.5 : state.previewQuality === "half" ? 0.75 : 1;
  const activeVid = state.mediaItems.find((m) => m.id === state.activeVideoId);
  let bw = 960, bh = 540;
  if (state.settings.aspect_ratio === "original" && activeVid?.width && activeVid?.height) {
    const sc = Math.min(960 / activeVid.width, 540 / activeVid.height, 1);
    bw = activeVid.width * sc;
    bh = activeVid.height * sc;
  } else if (state.settings.aspect_ratio === "9:16") {
    bw = 405; bh = 720;
  }
  return [Math.max(160, Math.round(bw * qScale)), Math.max(160, Math.round(bh * qScale))];
}

function renderPreview() {
  const canvas = $("previewCanvas");
  const [cw, ch] = getPreviewDimensions();
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const zoom = state.previewZoom;
  canvas.style.transform = zoom === "fit" ? "" : `scale(${zoom})`;

  const ctx = canvas.getContext("2d");
  const activeVid = state.mediaItems.find((m) => m.id === state.activeVideoId);
  drawKaraokeFrame(
    ctx, cw, ch, state.currentTime,
    state.lines, state.detectedLanguage, state.settings,
    activeVid ? $("videoPlayer") : null
  );

  $("tcCurrent").textContent = fmtTC(state.currentTime);
  $("tcTotal").textContent = fmtTC(state.duration);
  $("monitorMeta").textContent = `${state.settings.aspect_ratio === "9:16" ? "1080×1920" : state.settings.aspect_ratio === "original" && activeVid ? `${activeVid.width}×${activeVid.height}` : "1920×1080"} • ${state.settings.fps} FPS`;
  updatePlayheadUI();
  updateWordHighlightUI();
}

function seekTo(sec) {
  state.currentTime = Math.max(0, Math.min(state.duration, Number(sec) || 0));
  const audio = $("audioPlayer");
  const video = $("videoPlayer");
  if (audio.src && Math.abs(audio.currentTime - state.currentTime) > 0.05) {
    audio.currentTime = Math.min(state.currentTime, audio.duration || state.currentTime);
  }
  if (video.src && Math.abs(video.currentTime - state.currentTime) > 0.05) {
    video.currentTime = Math.min(state.currentTime, video.duration || state.currentTime);
  }
  renderPreview();
}

function playLoop() {
  if (!state.isPlaying) return;
  const audio = $("audioPlayer");
  if (audio.src && !audio.paused) {
    state.currentTime = audio.currentTime;
  } else {
    state.currentTime += 1 / 60;
    if (state.currentTime >= state.duration) {
      pausePlayback();
      state.currentTime = 0;
    }
  }
  renderPreview();
  state.rafId = requestAnimationFrame(playLoop);
}

function startPlayback() {
  if (state.isPlaying) return;
  state.isPlaying = true;
  $("playIcon").innerHTML = '<rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/>';
  const audio = $("audioPlayer");
  const video = $("videoPlayer");
  if (audio.src) {
    audio.currentTime = Math.min(state.currentTime, audio.duration || state.currentTime);
    audio.play().catch(() => {});
  }
  if (video.src) {
    video.currentTime = Math.min(state.currentTime, video.duration || state.currentTime);
    video.play().catch(() => {});
  }
  playLoop();
}

function pausePlayback() {
  state.isPlaying = false;
  $("playIcon").innerHTML = '<path d="M8 5v14l11-7z"/>';
  cancelAnimationFrame(state.rafId);
  $("audioPlayer").pause();
  $("videoPlayer").pause();
}

function updatePlayheadUI() {
  $("tlPlayhead").style.left = `${state.currentTime * state.zoom}px`;
}

function updateWordHighlightUI() {
  const t = state.currentTime;
  document.querySelectorAll(".clip-word").forEach((el) => {
    const s = Number(el.dataset.start);
    const e = Number(el.dataset.end);
    el.classList.toggle("current", t >= s && t <= e);
    el.classList.toggle("sung", t > e);
  });
}

function renderRuler(totalWidth) {
  const canvas = $("tlRuler");
  canvas.width = Math.max(totalWidth, 800);
  canvas.height = 24;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#101012";
  ctx.fillRect(0, 0, canvas.width, 24);
  ctx.strokeStyle = "#34302d";
  ctx.fillStyle = "#8b9098";
  ctx.font = "10px 'JetBrains Mono', monospace";

  const stepSec = state.zoom >= 120 ? 1 : state.zoom >= 55 ? 2 : 5;
  for (let s = 0; s <= Math.ceil(state.duration) + 2; s += stepSec) {
    const x = s * state.zoom;
    ctx.beginPath();
    ctx.moveTo(x, 12);
    ctx.lineTo(x, 24);
    ctx.stroke();
    ctx.fillText(fmtShort(s), x + 3, 10);
  }
}

function snapTime(val, ignoreLineId = null) {
  if (!state.snap) return val;
  const threshold = 8 / state.zoom; // 8px snap window
  const targets = [0, state.currentTime];
  for (const l of state.lines) {
    if (l.id === ignoreLineId) continue;
    targets.push(l.start, l.end);
  }
  for (const tgt of targets) {
    if (Math.abs(val - tgt) <= threshold) return tgt;
  }
  return val;
}

function attachClipDrag(el, line, mode) {
  el.onmousedown = (ev) => {
    ev.stopPropagation();
    selectLine(line.id);
    const startX = ev.clientX;
    const origStart = line.start;
    const origEnd = line.end;
    const origDur = Math.max(0.25, origEnd - origStart);
    const origWords = cloneLines(line.words || []);
    let changed = false;

    const onMove = (e) => {
      const dx = e.clientX - startX;
      const dt = dx / state.zoom;
      if (Math.abs(dx) > 2 && !changed) { pushUndo(); changed = true; }
      if (!changed) return;

      if (mode === "move") {
        let newStart = Math.max(0, snapTime(origStart + dt, line.id));
        const shift = newStart - origStart;
        line.start = Number(newStart.toFixed(3));
        line.end = Number((origEnd + shift).toFixed(3));
        line.words = origWords.map((w) => ({
          ...w,
          start: Number((w.start + shift).toFixed(3)),
          end: Number((w.end + shift).toFixed(3)),
        }));
      } else if (mode === "left") {
        const newStart = Math.max(0, Math.min(origEnd - 0.25, snapTime(origStart + dt, line.id)));
        line.start = Number(newStart.toFixed(3));
        redistributeWords(line);
      } else if (mode === "right") {
        const newEnd = Math.max(origStart + 0.25, snapTime(origEnd + dt, line.id));
        line.end = Number(newEnd.toFixed(3));
        redistributeWords(line);
      }
      renderTimeline();
      renderSubtitleList();
      syncInspectorFromSelected();
      renderPreview();
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (changed) saveProjectLocal();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
}

function redistributeWords(line) {
  const toks = (line.text || "").split(/\s+/).filter(Boolean);
  if (!toks.length) { line.words = []; return; }
  const dur = Math.max(0.2, line.end - line.start);
  const step = dur / toks.length;
  line.words = toks.map((w, i) => ({
    id: i,
    word: w,
    start: Number((line.start + i * step).toFixed(3)),
    end: Number((line.start + (i + 1) * step).toFixed(3)),
  }));
}

function renderTimeline() {
  recalcDuration();
  const totalWidth = Math.max(Math.ceil((state.duration + 2) * state.zoom), $("tlScroll").clientWidth || 800);
  $("tlStage").style.width = `${totalWidth}px`;
  renderRuler(totalWidth);

  // 1. Video track
  const tv = $("trackVideo");
  tv.innerHTML = "";
  const vid = state.mediaItems.find((m) => m.id === state.activeVideoId);
  if (vid) {
    const c = document.createElement("div");
    c.className = "clip clip-video";
    c.style.left = "0px";
    c.style.width = `${Math.max(40, (vid.duration || state.duration) * state.zoom)}px`;
    c.textContent = `🎬 ${vid.name}`;
    tv.appendChild(c);
  }

  // 2. Audio track with real waveform canvas
  const ta = $("trackAudio");
  ta.innerHTML = "";
  const aud = state.mediaItems.find((m) => m.id === state.activeMediaId);
  if (aud) {
    const wPx = Math.max(60, (aud.duration || state.duration) * state.zoom);
    const c = document.createElement("div");
    c.className = "clip clip-audio";
    c.style.left = "0px";
    c.style.width = `${wPx}px`;
    const wf = document.createElement("canvas");
    wf.width = Math.min(2400, Math.round(wPx));
    wf.height = 30;
    if (state.pcm16k) drawMiniWaveform(wf, state.pcm16k);
    c.appendChild(wf);
    ta.appendChild(c);
  }

  // 3. Subtitle segment track (draggable & trimmable!)
  const ts = $("trackSubtitles");
  ts.innerHTML = "";
  for (const line of state.lines) {
    const c = document.createElement("div");
    c.className = "clip clip-sub" + (line.id === state.selectedLineId ? " selected" : "") + (isRTLText(line.text, state.detectedLanguage) ? " rtl" : "");
    c.style.left = `${line.start * state.zoom}px`;
    c.style.width = `${Math.max(24, (line.end - line.start) * state.zoom)}px`;
    c.textContent = line.text;
    c.title = `${fmtTC(line.start)} → ${fmtTC(line.end)}: ${line.text}`;

    const hL = document.createElement("div");
    hL.className = "clip-handle left";
    const hR = document.createElement("div");
    hR.className = "clip-handle right";
    c.append(hL, hR);

    attachClipDrag(c, line, "move");
    attachClipDrag(hL, line, "left");
    attachClipDrag(hR, line, "right");
    ts.appendChild(c);
  }

  // 4. Karaoke word track
  const tw = $("trackWords");
  tw.innerHTML = "";
  for (const line of state.lines) {
    for (const w of line.words || []) {
      const chip = document.createElement("div");
      chip.className = "clip clip-word";
      chip.dataset.start = w.start;
      chip.dataset.end = w.end;
      chip.style.left = `${w.start * state.zoom}px`;
      chip.style.width = `${Math.max(18, (w.end - w.start) * state.zoom - 2)}px`;
      chip.textContent = w.word;
      chip.title = `${w.word} (${w.start.toFixed(2)}s - ${w.end.toFixed(2)}s)`;
      chip.onclick = (e) => { e.stopPropagation(); seekTo(w.start); };
      tw.appendChild(chip);
    }
  }

  // 5. Effects / overlay track
  const tf = $("trackEffects");
  tf.innerHTML = "";
  const fx = document.createElement("div");
  fx.className = "clip clip-fx";
  fx.style.left = "0px";
  fx.style.width = `${Math.max(80, state.duration * state.zoom)}px`;
  fx.textContent = `BG: ${state.settings.video_bg_mode} • ${state.settings.fit_mode} • Preset: ${state.activePreset || "Custom"}`;
  tf.appendChild(fx);

  updatePlayheadUI();
  updateWordHighlightUI();
}

function renderSubtitleList() {
  const pane = $("subtitleListPane");
  if (!state.lines.length) {
    pane.innerHTML = `<div class="empty-tip">Import media and run Auto-Generate Subtitles, or click <strong>+ Line</strong>.</div>`;
    return;
  }
  pane.innerHTML = "";
  for (const line of state.lines) {
    const item = document.createElement("div");
    item.className = "sub-item" + (line.id === state.selectedLineId ? " selected" : "");
    item.innerHTML = `
      <span class="sub-item-tc">${fmtTC(line.start)} → ${fmtTC(line.end)}</span>
      <span class="sub-item-txt ${isRTLText(line.text, state.detectedLanguage) ? "rtl" : ""}">${line.text}</span>
    `;
    item.onclick = () => { selectLine(line.id); seekTo(line.start); };
    pane.appendChild(item);
  }
}

function renderMediaLibrary() {
  const lib = $("mediaLibrary");
  lib.innerHTML = "";
  for (const item of state.mediaItems) {
    const card = document.createElement("div");
    card.className = "media-card";
    card.innerHTML = `
      <div class="media-thumb ${item.type === "video" ? "vid" : ""}">${item.type === "video" ? "🎬" : item.type === "image" ? "🖼" : "♫"}</div>
      <div class="media-name" title="${item.name}">${item.name}</div>
      <div class="media-dur">${fmtShort(item.duration)}</div>
    `;
    card.onclick = () => activateMedia(item.id);
    lib.appendChild(card);
  }
}

function selectLine(id) {
  state.selectedLineId = id;
  syncInspectorFromSelected();
  renderSubtitleList();
  renderTimeline();
}

function syncInspectorFromSelected() {
  const line = state.lines.find((l) => l.id === state.selectedLineId);
  const ta = $("clipTextInput");
  const st = $("clipStartInput");
  const en = $("clipEndInput");
  if (!line) {
    ta.value = "";
    st.value = "";
    en.value = "";
    ta.disabled = st.disabled = en.disabled = true;
    return;
  }
  ta.disabled = st.disabled = en.disabled = false;
  ta.value = line.text;
  ta.classList.toggle("rtl", isRTLText(line.text, state.detectedLanguage));
  st.value = line.start.toFixed(2);
  en.value = line.end.toFixed(2);
}

function syncControlsFromSettings() {
  const s = state.settings;
  $("topAspectSelect").value = s.aspect_ratio;
  $("videoBgMode").value = s.video_bg_mode;
  $("fitMode").value = s.fit_mode;
  $("fxDarkRange").value = s.dark_opacity;
  $("fxDarkVal").textContent = `${Math.round(s.dark_opacity * 100)}%`;
  $("fxOutlineRange").value = s.outline_width;
  $("fxOutlineVal").textContent = String(s.outline_width);
  $("fxShadowRange").value = s.shadow_depth;
  $("fxShadowVal").textContent = String(s.shadow_depth);
  $("bgCustomColor").value = s.bg_color;
  $("upcomingColor").value = s.upcoming_color;
  $("currentColor").value = s.current_color;
  $("sungColor").value = s.sung_color;
  $("outlineColor").value = s.outline_color;
  if ([...$("fontFamily").options].some((o) => o.value === s.font_family)) $("fontFamily").value = s.font_family;
  $("fontSize").value = s.font_size;
  $("fontBold").value = String(s.bold);
  $("textAlign").value = s.text_align;
  $("verticalPos").value = s.vertical_position;
  $("lineSpacing").value = s.line_spacing;
  $("langDir").value = state.detectedLanguage;
}

function renderPresetGrid() {
  const all = presetStore.getAll();
  const grid = $("presetGrid");
  grid.innerHTML = "";
  const names = Object.keys(all);
  $("presetCount").textContent = String(names.length);

  for (const name of names) {
    const p = all[name];
    const card = document.createElement("button");
    card.type = "button";
    card.className = "preset-card" + (state.activePreset === name ? " active" : "");
    card.title = p.description || name;
    card.innerHTML = `
      <div class="preset-swatch" style="background:${p.bg_color || "#000"}; color:${p.upcoming_color || "#fff"};">
        <span>Aa</span>&nbsp;<span style="color:${p.current_color || p.sung_color || "#ffd60a"};">Aa</span>
      </div>
      <div class="preset-name">${presetStore.isBuiltin(name) ? name : "★ " + name}</div>
    `;
    card.onclick = () => applyPreset(name);
    grid.appendChild(card);
  }
}

function applyPreset(name) {
  const p = presetStore.get(name);
  if (!p) return;
  state.activePreset = name;
  const s = state.settings;
  s.aspect_ratio = (p.aspect_ratio === "original" && !state.activeVideoId) ? "16:9" : (p.aspect_ratio || s.aspect_ratio);
  s.video_bg_mode = state.activeVideoId ? (p.video_bg_mode || "original") : "solid";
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
  if (state.detectedLanguage === "ur") s.font_family = "Noto Nastaliq Urdu";
  else if (state.detectedLanguage === "hi") s.font_family = "Noto Sans Devanagari";
  else s.font_family = p.font_family === "Arial" ? "Inter" : (p.font_family || s.font_family);

  presetStore.setLastUsed(name);
  syncControlsFromSettings();
  renderPresetGrid();
  renderTimeline();
  renderPreview();
  saveProjectLocal();
  setStatus($("presetStatus"), `Applied: ${name}`, "ok");
}

function addLineAtPlayhead(lang = null) {
  pushUndo();
  const useLang = lang || state.detectedLanguage || "en";
  if (lang) {
    state.detectedLanguage = lang;
    if (lang === "ur") state.settings.font_family = "Noto Nastaliq Urdu";
    else if (lang === "hi") state.settings.font_family = "Noto Sans Devanagari";
    else state.settings.font_family = "Inter";
    syncControlsFromSettings();
  }
  const text = useLang === "ur" ? "دل کی بات زبان پر" : useLang === "hi" ? "दिल की बात जुबान पर" : "Sing along with me";
  const start = Number(Math.max(0, state.currentTime).toFixed(2));
  const end = Number((start + 3.0).toFixed(2));
  const id = Date.now() + Math.floor(Math.random() * 1000);
  const line = { id, start, end, text, words: [] };
  redistributeWords(line);
  state.lines.push(line);
  state.lines.sort((a, b) => a.start - b.start);
  selectLine(id);
  refreshAllViews();
  saveProjectLocal();
}

function splitSelectedAtPlayhead() {
  const idx = state.lines.findIndex((l) => l.id === state.selectedLineId);
  if (idx < 0) return;
  const line = state.lines[idx];
  const t = state.currentTime;
  if (t <= line.start + 0.2 || t >= line.end - 0.2) return;
  pushUndo();

  const words = line.words || [];
  let splitIdx = words.findIndex((w) => w.start >= t);
  if (splitIdx <= 0) splitIdx = Math.max(1, Math.floor(words.length / 2));

  const leftWords = words.slice(0, splitIdx);
  const rightWords = words.slice(splitIdx);
  const newLine = {
    id: Date.now(),
    start: Number(t.toFixed(3)),
    end: line.end,
    text: rightWords.map((w) => w.word).join(" ") || line.text,
    words: rightWords.length ? rightWords : [],
  };
  line.end = Number(t.toFixed(3));
  line.text = leftWords.map((w) => w.word).join(" ") || line.text;
  line.words = leftWords.length ? leftWords : [];
  if (!line.words.length) redistributeWords(line);
  if (!newLine.words.length) redistributeWords(newLine);

  state.lines.splice(idx + 1, 0, newLine);
  selectLine(newLine.id);
  refreshAllViews();
  saveProjectLocal();
}

function mergeSelectedWithNext() {
  const idx = state.lines.findIndex((l) => l.id === state.selectedLineId);
  if (idx < 0 || idx >= state.lines.length - 1) return;
  pushUndo();
  const a = state.lines[idx];
  const b = state.lines[idx + 1];
  a.end = Math.max(a.end, b.end);
  a.text = `${a.text} ${b.text}`.trim();
  a.words = [...(a.words || []), ...(b.words || [])];
  state.lines.splice(idx + 1, 1);
  refreshAllViews();
  saveProjectLocal();
}

function deleteSelectedLine() {
  const idx = state.lines.findIndex((l) => l.id === state.selectedLineId);
  if (idx < 0) return;
  pushUndo();
  state.lines.splice(idx, 1);
  state.selectedLineId = state.lines[0]?.id ?? null;
  refreshAllViews();
  saveProjectLocal();
}

function refreshAllViews() {
  renderMediaLibrary();
  renderSubtitleList();
  renderTimeline();
  syncInspectorFromSelected();
  renderPreview();
}

async function importFiles(fileList) {
  for (const file of Array.from(fileList || [])) {
    const isVideo = file.type.startsWith("video/") || /\.(mp4|mkv|mov|avi|webm)$/i.test(file.name);
    const isImage = file.type.startsWith("image/");
    const type = isVideo ? "video" : isImage ? "image" : "audio";
    const url = URL.createObjectURL(file);
    const item = {
      id: "m_" + Date.now() + "_" + Math.floor(Math.random() * 10000),
      name: file.name, type, url, file, duration: 0, width: 0, height: 0,
    };
    state.mediaItems.push(item);
    await activateMedia(item.id);
  }
}

async function activateMedia(id) {
  const item = state.mediaItems.find((m) => m.id === id);
  if (!item) return;

  if (item.type === "video") {
    state.activeVideoId = item.id;
    state.activeMediaId = item.id;
    state.settings.video_bg_mode = "original";
    const vid = $("videoPlayer");
    const aud = $("audioPlayer");
    vid.src = item.url;
    aud.src = item.url;
    await new Promise((r) => { vid.onloadedmetadata = r; vid.onerror = r; });
    item.duration = vid.duration || 0;
    item.width = vid.videoWidth || 0;
    item.height = vid.videoHeight || 0;
  } else if (item.type === "audio") {
    state.activeMediaId = item.id;
    const aud = $("audioPlayer");
    aud.src = item.url;
    await new Promise((r) => { aud.onloadedmetadata = r; aud.onerror = r; });
    item.duration = aud.duration || 0;
  }

  $("transcribeBtn").disabled = !(item.type === "audio" || item.type === "video");

  if (item.type === "audio" || item.type === "video") {
    try {
      const dec = await decodeTo16kMono(item.file, (m) => setStatus($("transcribeStatus"), m));
      state.pcm16k = dec.pcm;
      if (!item.duration) item.duration = dec.duration;
      $("transcribeStatus").classList.add("hidden");
    } catch (err) {
      setStatus($("transcribeStatus"), `Audio decode note: ${err.message}`, "err");
    }
  }
  syncControlsFromSettings();
  refreshAllViews();
}

async function runTranscribe() {
  const media = state.mediaItems.find((m) => m.id === state.activeMediaId);
  if (!media) return;
  $("transcribeBtn").disabled = true;
  $("cancelTranscribeBtn").classList.remove("hidden");
  $("trProgressWrap").classList.remove("hidden");
  $("trProgressFill").style.width = "5%";

  try {
    if (!state.pcm16k) {
      const dec = await decodeTo16kMono(media.file, (m) => setStatus($("transcribeStatus"), m));
      state.pcm16k = dec.pcm;
    }
    if (whisperWorker) whisperWorker.terminate();
    whisperWorker = new Worker("./whisper-worker.js", { type: "module" });

    whisperWorker.onmessage = (e) => {
      const { type, message, progress, result } = e.data || {};
      if (type === "status") setStatus($("transcribeStatus"), message);
      else if (type === "progress") { $("trProgressFill").style.width = `${progress}%`; setStatus($("transcribeStatus"), message); }
      else if (type === "done") {
        pushUndo();
        state.lines = (result.lines || []).map((l, idx) => ({ ...l, id: idx + 1 }));
        state.detectedLanguage = result.language || "en";
        if (state.detectedLanguage === "ur") state.settings.font_family = "Noto Nastaliq Urdu";
        else if (state.detectedLanguage === "hi") state.settings.font_family = "Noto Sans Devanagari";
        state.selectedLineId = state.lines[0]?.id ?? null;
        $("trProgressFill").style.width = "100%";
        $("transcribeBtn").disabled = false;
        $("cancelTranscribeBtn").classList.add("hidden");
        syncControlsFromSettings();
        refreshAllViews();
        saveProjectLocal();
        setStatus($("transcribeStatus"), `Generated ${state.lines.length} subtitle clips (${result.words.length} words).`, "ok");
      } else if (type === "error") {
        $("transcribeBtn").disabled = false;
        $("cancelTranscribeBtn").classList.add("hidden");
        setStatus($("transcribeStatus"), `Error: ${message}`, "err");
      }
    };

    whisperWorker.postMessage({
      type: "transcribe",
      payload: {
        audioData: state.pcm16k,
        modelId: $("modelSelect").value,
        language: $("languageSelect").value,
        device: $("deviceSelect").value,
        maxWordsPerLine: Number($("wordsPerLine").value) || 5,
      },
    });
  } catch (err) {
    $("transcribeBtn").disabled = false;
    $("cancelTranscribeBtn").classList.add("hidden");
    setStatus($("transcribeStatus"), err.message, "err");
  }
}

async function initCapabilities() {
  caps = await detectCapabilities();
  $("pillWebGPU").textContent = caps.webGPU ? "WebGPU" : "WASM";
  $("pillWebGPU").classList.add(caps.webGPU ? "ok" : "warn");
  $("pillExport").textContent = caps.bestExportMime ? caps.bestExportExt.toUpperCase() : "No Export";
  $("pillExport").classList.add(caps.bestExportExt === "mp4" ? "ok" : "warn");

  if (caps.webGPU) {
    const opt = document.createElement("option");
    opt.value = "webgpu";
    opt.textContent = "WebGPU (GPU Accelerated)";
    $("deviceSelect").prepend(opt);
    $("deviceSelect").value = "webgpu";
  }
  $("exportFormatNote").textContent = caps.bestExportMime
    ? `Browser supports real ${caps.bestExportExt.toUpperCase()} export (${caps.bestExportMime}).`
    : "MediaRecorder is not supported in this browser.";
}

function bindEvents() {
  // Left rail tabs
  document.querySelectorAll(".rail-btn").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".rail-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".drawer-pane").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`pane-${btn.dataset.tab}`).classList.add("active");
    };
  });

  // Import media
  const inp = $("mediaInput");
  $("importMediaBtn").onclick = $("addMediaPaneBtn").onclick = () => inp.click();
  $("dropzone").onclick = () => inp.click();
  inp.onchange = (e) => importFiles(e.target.files);
  $("dropzone").ondragover = (e) => { e.preventDefault(); $("dropzone").classList.add("drag"); };
  $("dropzone").ondragleave = () => $("dropzone").classList.remove("drag");
  $("dropzone").ondrop = (e) => { e.preventDefault(); $("dropzone").classList.remove("drag"); importFiles(e.dataTransfer.files); };

  // Toolbar
  $("projectName").onchange = (e) => { state.projectName = e.target.value; saveProjectLocal(); };
  $("undoBtn").onclick = undo;
  $("redoBtn").onclick = redo;
  $("saveProjectBtn").onclick = saveProjectLocal;
  $("topAspectSelect").onchange = (e) => { state.settings.aspect_ratio = e.target.value; renderPreview(); saveProjectLocal(); };
  $("previewQualitySelect").onchange = (e) => { state.previewQuality = e.target.value; renderPreview(); };

  // Transport
  $("playPauseBtn").onclick = () => state.isPlaying ? pausePlayback() : startPlayback();
  $("seekBackBtn").onclick = () => seekTo(state.currentTime - 2);
  $("seekFwdBtn").onclick = () => seekTo(state.currentTime + 2);
  $("previewZoom").onchange = (e) => { state.previewZoom = e.target.value; renderPreview(); };
  $("fullscreenBtn").onclick = () => $("previewCanvas").requestFullscreen?.();

  // Timeline scrub on ruler
  $("tlRuler").onmousedown = (e) => {
    const scrub = (ev) => {
      const rect = $("tlRuler").getBoundingClientRect();
      const x = Math.max(0, ev.clientX - rect.left);
      seekTo(x / state.zoom);
    };
    scrub(e);
    const onUp = () => { window.removeEventListener("mousemove", scrub); window.removeEventListener("mouseup", onUp); };
    window.addEventListener("mousemove", scrub);
    window.addEventListener("mouseup", onUp);
  };

  // Timeline toolbar
  $("tlSplitBtn").onclick = $("inspSplitBtn").onclick = splitSelectedAtPlayhead;
  $("tlDeleteBtn").onclick = $("inspDelBtn").onclick = deleteSelectedLine;
  $("tlMergeBtn").onclick = $("inspMergeBtn").onclick = mergeSelectedWithNext;
  $("tlSnapBtn").onclick = () => { state.snap = !state.snap; $("tlSnapBtn").classList.toggle("active", state.snap); };
  $("tlZoomRange").oninput = (e) => { state.zoom = Number(e.target.value); $("tlZoomLabel").textContent = `${state.zoom} px/s`; renderTimeline(); };
  $("tlZoomOutBtn").onclick = () => { state.zoom = Math.max(30, state.zoom - 15); $("tlZoomRange").value = state.zoom; $("tlZoomLabel").textContent = `${state.zoom} px/s`; renderTimeline(); };
  $("tlZoomInBtn").onclick = () => { state.zoom = Math.min(220, state.zoom + 15); $("tlZoomRange").value = state.zoom; $("tlZoomLabel").textContent = `${state.zoom} px/s`; renderTimeline(); };

  // Subtitle / text creation
  $("addSubBtn").onclick = () => addLineAtPlayhead();
  document.querySelectorAll(".tpl-card").forEach((c) => { c.onclick = () => addLineAtPlayhead(c.dataset.tpl); });

  // Transcribe
  $("transcribeBtn").onclick = runTranscribe;
  $("cancelTranscribeBtn").onclick = () => {
    if (whisperWorker) { whisperWorker.terminate(); whisperWorker = null; }
    $("transcribeBtn").disabled = false;
    $("cancelTranscribeBtn").classList.add("hidden");
    setStatus($("transcribeStatus"), "Cancelled.");
  };

  // Inspector bindings
  $("clipTextInput").oninput = (e) => {
    const line = state.lines.find((l) => l.id === state.selectedLineId);
    if (!line) return;
    line.text = e.target.value;
    redistributeWords(line);
    renderTimeline();
    renderSubtitleList();
    renderPreview();
  };
  $("clipStartInput").onchange = (e) => {
    const line = state.lines.find((l) => l.id === state.selectedLineId);
    if (!line) return;
    line.start = Math.max(0, Number(e.target.value) || 0);
    if (line.end <= line.start) line.end = line.start + 0.5;
    redistributeWords(line);
    renderTimeline();
    renderPreview();
  };
  $("clipEndInput").onchange = (e) => {
    const line = state.lines.find((l) => l.id === state.selectedLineId);
    if (!line) return;
    line.end = Math.max(line.start + 0.2, Number(e.target.value) || line.start + 0.5);
    redistributeWords(line);
    renderTimeline();
    renderPreview();
  };

  const bindStyle = (id, key, isNum = false, isBool = false) => {
    $(id).oninput = $(id).onchange = (e) => {
      state.settings[key] = isBool ? e.target.value === "true" : isNum ? Number(e.target.value) : e.target.value;
      if (id === "fxDarkRange") $("fxDarkVal").textContent = `${Math.round(state.settings.dark_opacity * 100)}%`;
      if (id === "fxOutlineRange") $("fxOutlineVal").textContent = String(state.settings.outline_width);
      if (id === "fxShadowRange") $("fxShadowVal").textContent = String(state.settings.shadow_depth);
      renderTimeline();
      renderPreview();
    };
  };
  bindStyle("fontFamily", "font_family");
  bindStyle("fontSize", "font_size", true);
  bindStyle("fontBold", "bold", false, true);
  bindStyle("textAlign", "text_align");
  bindStyle("verticalPos", "vertical_position");
  bindStyle("lineSpacing", "line_spacing", true);
  bindStyle("upcomingColor", "upcoming_color");
  bindStyle("currentColor", "current_color");
  bindStyle("sungColor", "sung_color");
  bindStyle("outlineColor", "outline_color");
  bindStyle("fxDarkRange", "dark_opacity", true);
  bindStyle("fxOutlineRange", "outline_width", true);
  bindStyle("fxShadowRange", "shadow_depth", true);
  bindStyle("videoBgMode", "video_bg_mode");
  bindStyle("fitMode", "fit_mode");

  $("langDir").onchange = (e) => { state.detectedLanguage = e.target.value; renderTimeline(); renderSubtitleList(); renderPreview(); };
  document.querySelectorAll("#bgSwatches .swatch").forEach((sw) => {
    sw.onclick = () => {
      document.querySelectorAll("#bgSwatches .swatch").forEach((x) => x.classList.remove("active"));
      sw.classList.add("active");
      state.settings.bg_color = sw.dataset.color;
      $("bgCustomColor").value = sw.dataset.color;
      renderPreview();
    };
  });
  $("bgCustomColor").oninput = (e) => { state.settings.bg_color = e.target.value; renderPreview(); };

  // Audio volume / mute
  const toggleMute = () => {
    state.muted = !state.muted;
    $("audioPlayer").muted = state.muted;
    $("muteBtn").textContent = state.muted ? "Unmute" : "Mute";
    $("hdrMuteBtn").textContent = state.muted ? "🔇" : "🔊";
  };
  $("muteBtn").onclick = $("hdrMuteBtn").onclick = toggleMute;
  $("volumeSlider").oninput = (e) => {
    state.volume = Number(e.target.value);
    $("audioPlayer").volume = state.volume;
    $("volumeVal").textContent = `${Math.round(state.volume * 100)}%`;
  };

  // Presets CRUD
  $("savePresetBtn").onclick = () => {
    const name = prompt("Name for new preset:");
    if (!name?.trim()) return;
    if (presetStore.get(name.trim()) && !confirm(`Overwrite "${name.trim()}"?`)) return;
    const saved = presetStore.save(name.trim(), state.settings, prompt("Short description:", "") || "");
    state.activePreset = saved;
    renderPresetGrid();
    setStatus($("presetStatus"), `Saved: ${saved}`, "ok");
  };
  $("dupPresetBtn").onclick = () => {
    const src = state.activePreset || presetStore.names()[0];
    const name = prompt(`Duplicate "${src}" as:`, `${src} Copy`);
    if (!name?.trim()) return;
    const saved = presetStore.duplicate(src, name.trim());
    state.activePreset = saved;
    renderPresetGrid();
    setStatus($("presetStatus"), `Duplicated: ${saved}`, "ok");
  };
  $("delPresetBtn").onclick = () => {
    const name = state.activePreset;
    if (!name || presetStore.isBuiltin(name)) { setStatus($("presetStatus"), "Select a custom preset to delete.", "err"); return; }
    if (!confirm(`Delete custom preset "${name}"?`)) return;
    presetStore.delete(name);
    state.activePreset = presetStore.names()[0];
    renderPresetGrid();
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
      const n = presetStore.importJSON(await f.text());
      renderPresetGrid();
      setStatus($("presetStatus"), `Imported ${n} preset(s)!`, "ok");
    } catch (err) { setStatus($("presetStatus"), err.message, "err"); }
    e.target.value = "";
  };

  // Export Modal
  $("openExportBtn").onclick = () => $("exportModal").classList.remove("hidden");
  $("closeExportBtn").onclick = () => $("exportModal").classList.add("hidden");
  $("startExportBtn").onclick = async () => {
    const media = state.mediaItems.find((m) => m.id === state.activeMediaId);
    if (!media || !state.lines.length) {
      setStatus($("exportStatus"), "Import audio/video and add/generate at least one subtitle clip first.", "err");
      return;
    }
    if (!caps?.bestExportMime) {
      setStatus($("exportStatus"), "Browser does not support MediaRecorder video export.", "err");
      return;
    }
    const resP = Number($("exportResSelect").value) || 1080;
    const fps = Number($("exportFpsSelect").value) || 30;
    const isPortrait = state.settings.aspect_ratio === "9:16";
    const width = isPortrait ? (resP === 720 ? 720 : 1080) : (resP === 720 ? 1280 : 1920);
    const height = isPortrait ? (resP === 720 ? 1280 : 1920) : (resP === 720 ? 720 : 1080);

    $("startExportBtn").disabled = true;
    $("cancelExportBtn").classList.remove("hidden");
    $("exportProgressWrap").classList.remove("hidden");
    $("finalVideoWrap").classList.add("hidden");
    setStatus($("exportStatus"), `Rendering ${width}×${height} @ ${fps} FPS (${caps.bestExportExt.toUpperCase()})...`);
    exportAbort = new AbortController();

    try {
      const out = await exportKaraokeVideo({
        mediaUrl: media.url,
        isVideo: media.type === "video",
        videoSourceEl: $("videoPlayer"),
        duration: media.duration || state.duration,
        lines: state.lines,
        language: state.detectedLanguage,
        settings: state.settings,
        width, height, fps,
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
      const fname = `${state.projectName.replace(/[^a-z0-9_-]+/gi, "_")}_${width}x${height}.${out.ext}`;
      $("finalVideo").src = state.exportUrl;
      $("downloadLink").href = state.exportUrl;
      $("downloadLink").download = fname;
      $("downloadLink").textContent = `Download ${fname} (${(out.blob.size / 1024 / 1024).toFixed(2)} MB)`;
      $("finalVideoWrap").classList.remove("hidden");
      setStatus($("exportStatus"), `Export complete!`, "ok");
    } catch (err) {
      setStatus($("exportStatus"), err.message, err.message.includes("cancelled") ? "" : "err");
    } finally {
      $("startExportBtn").disabled = false;
      $("cancelExportBtn").classList.add("hidden");
    }
  };
  $("cancelExportBtn").onclick = () => exportAbort?.abort();

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (e.code === "Space") { e.preventDefault(); state.isPlaying ? pausePlayback() : startPlayback(); }
    else if (e.key.toLowerCase() === "s") splitSelectedAtPlayhead();
    else if (e.key === "Delete" || e.key === "Backspace") deleteSelectedLine();
    else if (e.key === "ArrowLeft") seekTo(state.currentTime - 1);
    else if (e.key === "ArrowRight") seekTo(state.currentTime + 1);
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
  });
}

(async () => {
  bindEvents();
  await initCapabilities();
  await presetStore.init();
  loadProjectLocal();
  // Seed initial sample Urdu + English demo segments if fresh so timeline looks rich & testable immediately
  if (!state.lines.length) {
    state.detectedLanguage = "ur";
    state.settings.font_family = "Noto Nastaliq Urdu";
    state.activePreset = "Royal Urdu";
    const p = presetStore.get("Royal Urdu");
    if (p) Object.assign(state.settings, { bg_color: p.bg_color, upcoming_color: p.upcoming_color, current_color: p.current_color, sung_color: p.sung_color, font_size: p.font_size });
    state.lines = [
      { id: 1, start: 0.3, end: 3.6, text: "دل کی بات زبان پر آئی", words: [] },
      { id: 2, start: 4.0, end: 7.4, text: "آج ہر لفظ گنگنانے دو", words: [] },
    ];
    state.lines.forEach(redistributeWords);
    state.selectedLineId = 1;
    state.currentTime = 1.6;
  }
  syncControlsFromSettings();
  renderPresetGrid();
  refreshAllViews();
})();
