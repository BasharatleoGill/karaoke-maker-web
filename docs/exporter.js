// Pure Browser Canvas + MediaRecorder Video Exporter
// - Supports Audio-only (solid BG) and Video input (original / dark / blur / solid + crop / fit / blur_bg)
// - Native browser HarfBuzz/DirectWrite text shaping on Canvas (Urdu RTL Nastaliq, Hindi Devanagari, English)
// - 3-color word-by-word karaoke highlighting (upcoming, current word, already sung)
// - Mixes real audio via Web Audio API createMediaStreamDestination()
// - Honestly uses browser-supported MP4 MIME when available, or WebM fallback

export function isRTLText(text, lang) {
  if (lang === "ur") return true;
  return /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text || "");
}

function findActiveLine(lines, t) {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const nextStart = i + 1 < lines.length ? lines[i + 1].start : l.end + 10;
    const showStart = Math.max(0, l.start - 0.35);
    const showEnd = Math.min(nextStart, l.end + 0.45);
    if (t >= showStart && t <= showEnd) return l;
  }
  return null;
}

function drawVideoBackground(ctx, videoEl, width, height, settings) {
  const vw = videoEl.videoWidth || width;
  const vh = videoEl.videoHeight || height;
  const mode = settings.video_bg_mode || "original";
  const fit = settings.fit_mode || "crop";

  ctx.save();
  ctx.fillStyle = settings.bg_color || "#000000";
  ctx.fillRect(0, 0, width, height);

  if (mode === "blur") {
    ctx.filter = "blur(20px)";
  }

  if (fit === "blur_bg") {
    // Draw blurred cover fill behind crisp contained video (never stretches)
    const coverScale = Math.max(width / vw, height / vh);
    const cw = vw * coverScale;
    const ch = vh * coverScale;
    ctx.save();
    ctx.filter = "blur(26px)";
    ctx.drawImage(videoEl, (width - cw) / 2, (height - ch) / 2, cw, ch);
    ctx.restore();

    const fitScale = Math.min(width / vw, height / vh);
    const fw = vw * fitScale;
    const fh = vh * fitScale;
    ctx.drawImage(videoEl, (width - fw) / 2, (height - fh) / 2, fw, fh);
  } else if (fit === "fit") {
    const fitScale = Math.min(width / vw, height / vh);
    const fw = vw * fitScale;
    const fh = vh * fitScale;
    ctx.drawImage(videoEl, (width - fw) / 2, (height - fh) / 2, fw, fh);
  } else {
    // crop (cover)
    const coverScale = Math.max(width / vw, height / vh);
    const cw = vw * coverScale;
    const ch = vh * coverScale;
    ctx.drawImage(videoEl, (width - cw) / 2, (height - ch) / 2, cw, ch);
  }

  ctx.filter = "none";
  if (mode === "dark") {
    const alpha = Math.max(0.05, Math.min(0.85, Number(settings.dark_opacity) || 0.45));
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.restore();
}

export function drawKaraokeFrame(ctx, width, height, t, lines, language, settings, videoEl = null) {
  const useVideo = Boolean(videoEl && videoEl.readyState >= 2 && settings.video_bg_mode !== "solid");
  if (useVideo) {
    drawVideoBackground(ctx, videoEl, width, height, settings);
  } else {
    ctx.fillStyle = settings.bg_color || "#000000";
    ctx.fillRect(0, 0, width, height);
  }

  const line = findActiveLine(lines, t);
  if (!line || !line.words || !line.words.length) return;

  const fullText = line.words.map((w) => w.word).join(" ");
  const rtl = isRTLText(fullText, language);

  // Scale font proportionally if exporting at reduced low-resource resolution
  const refW = settings.aspect_ratio === "9:16" ? 1080 : 1920;
  const scaleFactor = width / refW;
  const fontSize = Math.max(18, Math.round((Number(settings.font_size) || 72) * scaleFactor));
  const weight = settings.bold ? "700" : "400";
  const fontFamily = settings.font_family || (rtl ? "Noto Nastaliq Urdu" : "Inter");

  ctx.save();
  ctx.font = `${weight} ${fontSize}px "${fontFamily}", "Jameel Noori Nastaleeq", "Noto Nastaliq Urdu", "Noto Naskh Arabic", "Noto Sans Devanagari", "Nirmala UI", Arial, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.lineJoin = "round";

  const maxLineWidth = width * 0.86;
  const spaceW = ctx.measureText(" ").width;

  // Wrap words into visual rows
  const rows = [];
  let curRow = [];
  let curW = 0;
  for (const w of line.words) {
    const ww = ctx.measureText(w.word).width;
    const add = curRow.length ? spaceW + ww : ww;
    if (curRow.length && curW + add > maxLineWidth) {
      rows.push({ words: curRow, width: curW });
      curRow = [{ ...w, wWidth: ww }];
      curW = ww;
    } else {
      curRow.push({ ...w, wWidth: ww });
      curW += add;
    }
  }
  if (curRow.length) rows.push({ words: curRow, width: curW });

  const lineHeight = fontSize * (Number(settings.line_spacing) || 1.3);
  const totalBlockH = rows.length * lineHeight;
  const marginV = (Number(settings.margin_v) || 90) * scaleFactor;
  const vPos = settings.vertical_position || "middle";
  let startY;
  if (vPos === "top") {
    startY = marginV + lineHeight / 2;
  } else if (vPos === "bottom") {
    startY = height - marginV - totalBlockH + lineHeight / 2;
  } else {
    startY = (height - totalBlockH) / 2 + lineHeight / 2;
  }

  const align = settings.text_align || "center";
  const outlineW = Math.max(0, (Number(settings.outline_width) || 0) * scaleFactor * 1.4);
  const shadowD = Math.max(0, (Number(settings.shadow_depth) || 0) * scaleFactor);
  ctx.strokeStyle = settings.outline_color || "#000000";
  ctx.lineWidth = outlineW;
  ctx.shadowColor = shadowD > 0 ? "rgba(0,0,0,0.85)" : "transparent";
  ctx.shadowOffsetX = shadowD;
  ctx.shadowOffsetY = shadowD;
  ctx.shadowBlur = shadowD * 1.5;

  const sidePad = width * 0.07;

  rows.forEach((row, rIdx) => {
    const y = startY + rIdx * lineHeight;
    let x;
    if (rtl) {
      ctx.textAlign = "right";
      if (align === "left") x = sidePad + row.width;
      else if (align === "right") x = width - sidePad;
      else x = width / 2 + row.width / 2;
    } else {
      ctx.textAlign = "left";
      if (align === "left") x = sidePad;
      else if (align === "right") x = width - sidePad - row.width;
      else x = width / 2 - row.width / 2;
    }

    for (const w of row.words) {
      let color = settings.upcoming_color || "#FFFFFF";
      if (t >= w.start && t <= w.end) {
        color = settings.current_color || settings.sung_color || "#FFD60A";
      } else if (t > w.end) {
        color = settings.sung_color || "#FFD60A";
      }

      ctx.fillStyle = color;
      if (outlineW > 0) ctx.strokeText(w.word, x, y);
      ctx.fillText(w.word, x, y);

      if (rtl) x -= w.wWidth + spaceW;
      else x += w.wWidth + spaceW;
    }
  });

  ctx.restore();
}

export async function exportKaraokeVideo({
  mediaUrl,
  isVideo,
  videoSourceEl,
  duration,
  lines,
  language,
  settings,
  width,
  height,
  fps,
  mimeType,
  ext,
  onProgress,
  signal,
}) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  // Create dedicated playback element for clean real-time capture
  const exportAudioEl = isVideo && videoSourceEl ? document.createElement("video") : document.createElement("audio");
  exportAudioEl.src = mediaUrl;
  exportAudioEl.crossOrigin = "anonymous";
  exportAudioEl.muted = false;
  exportAudioEl.preload = "auto";
  await new Promise((resolve, reject) => {
    exportAudioEl.onloadedmetadata = resolve;
    exportAudioEl.onerror = () => reject(new Error("Could not load media for export."));
  });

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  const sourceNode = audioCtx.createMediaElementSource(exportAudioEl);
  const destNode = audioCtx.createMediaStreamDestination();
  sourceNode.connect(destNode);
  // Also allow silent/muted monitoring without feedback? Keep only destNode so user isn't blasted.

  const canvasStream = canvas.captureStream(fps);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...destNode.stream.getAudioTracks(),
  ]);

  const recorderOpts = mimeType ? { mimeType, videoBitsPerSecond: width >= 1280 ? 5_000_000 : 2_800_000 } : {};
  const recorder = new MediaRecorder(combinedStream, recorderOpts);
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  let cancelled = false;
  let rafId = null;

  const cleanup = async () => {
    if (rafId) cancelAnimationFrame(rafId);
    try { exportAudioEl.pause(); } catch (_) {}
    combinedStream.getTracks().forEach((t) => t.stop());
    await audioCtx.close().catch(() => {});
  };

  return await new Promise((resolve, reject) => {
    if (signal) {
      signal.addEventListener("abort", () => {
        cancelled = true;
        if (recorder.state !== "inactive") recorder.stop();
        cleanup().then(() => reject(new Error("Export cancelled by user.")));
      });
    }

    recorder.onerror = (e) => {
      cleanup().then(() => reject(e.error || new Error("MediaRecorder error during export.")));
    };

    recorder.onstop = async () => {
      if (cancelled) return;
      await cleanup();
      const blob = new Blob(chunks, { type: mimeType || `video/${ext}` });
      resolve({ blob, ext, mimeType: blob.type });
    };

    const startWall = performance.now();
    const renderLoop = () => {
      if (cancelled) return;
      const t = exportAudioEl.currentTime || 0;
      drawKaraokeFrame(ctx, width, height, t, lines, language, settings, isVideo ? exportAudioEl : null);
      const pct = Math.min(99, (t / Math.max(0.1, duration)) * 100);
      const elapsed = (performance.now() - startWall) / 1000;
      const eta = t > 0.3 ? Math.max(0, duration - t) : null;
      if (onProgress) onProgress(pct, eta, elapsed);
      if (!exportAudioEl.ended && t < duration - 0.02) {
        rafId = requestAnimationFrame(renderLoop);
      } else {
        if (recorder.state !== "inactive") recorder.stop();
      }
    };

    exportAudioEl.onended = () => {
      drawKaraokeFrame(ctx, width, height, duration, lines, language, settings, isVideo ? exportAudioEl : null);
      if (onProgress) onProgress(100, 0, (performance.now() - startWall) / 1000);
      if (recorder.state !== "inactive") recorder.stop();
    };

    recorder.start(250);
    audioCtx.resume().then(() => {
      exportAudioEl.play().then(renderLoop).catch((err) => {
        cleanup().then(() => reject(err));
      });
    });
  });
}
