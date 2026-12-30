// Web Audio API utilities:
// - Decode uploaded audio/video file to 16 kHz mono Float32Array for local Whisper inference
// - Draw a clean mini waveform onto a <canvas>

export async function decodeTo16kMono(file, onStatus) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) throw new Error("Web Audio API is not supported in this browser.");

  if (onStatus) onStatus("Decoding audio locally with Web Audio API...");
  const arrayBuffer = await file.arrayBuffer();
  const ctx = new AudioCtx();
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer);
  } finally {
    await ctx.close().catch(() => {});
  }

  // Mix down to mono and resample to 16 kHz using OfflineAudioContext
  const targetRate = 16000;
  const frameCount = Math.ceil(decoded.duration * targetRate);
  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const resampled = await offline.startRendering();
  const pcm = resampled.getChannelData(0);

  return {
    pcm: new Float32Array(pcm), // copy so OfflineAudioContext buffer can be GC'd
    duration: decoded.duration,
  };
}

export function drawMiniWaveform(canvas, pcm) {
  if (!canvas || !pcm || !pcm.length) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = "#141923";
  ctx.fillRect(0, 0, w, h);

  const step = Math.max(1, Math.floor(pcm.length / w));
  const mid = h / 2;
  ctx.fillStyle = "#6366f1";

  for (let x = 0; x < w; x++) {
    let peak = 0;
    const start = x * step;
    const end = Math.min(pcm.length, start + step);
    for (let i = start; i < end; i++) {
      const v = Math.abs(pcm[i]);
      if (v > peak) peak = v;
    }
    const barH = Math.max(2, peak * h * 0.9);
    ctx.fillRect(x, mid - barH / 2, 1, barH);
  }
}
