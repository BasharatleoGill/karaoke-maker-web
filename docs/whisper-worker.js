// Web Worker for 100% browser-local Whisper transcription using Transformers.js.
// Audio stays completely inside the user's browser — never uploaded to any server.

let transcriber = null;
let loadedModel = null;
let loadedDevice = null;

self.onmessage = async (event) => {
  const { type, payload } = event.data || {};
  if (type !== "transcribe") return;

  const { audioData, modelId, language, device, maxWordsPerLine } = payload;

  try {
    self.postMessage({ type: "status", message: `Loading local AI library (Transformers.js)...` });
    const { pipeline, env } = await import(
      "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js"
    );

    env.allowLocalModels = false;
    env.useBrowserCache = true;

    const chosenDevice = device || "wasm";

    if (!transcriber || loadedModel !== modelId || loadedDevice !== chosenDevice) {
      self.postMessage({
        type: "status",
        message: `Downloading/loading ${modelId} (${chosenDevice.toUpperCase()}) — cached in browser after first run...`,
      });
      transcriber = await pipeline("automatic-speech-recognition", modelId, {
        device: chosenDevice,
        dtype: chosenDevice === "webgpu" ? "fp32" : "q8",
        progress_callback: (prog) => {
          if (prog.status === "progress" && typeof prog.progress === "number") {
            self.postMessage({
              type: "progress",
              progress: Math.round(prog.progress),
              message: `Loading model ${prog.file || ""}: ${Math.round(prog.progress)}%`,
            });
          }
        },
      });
      loadedModel = modelId;
      loadedDevice = chosenDevice;
    }

    self.postMessage({ type: "status", message: "Transcribing locally with word-level timestamps..." });

    const options = {
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: "word",
      task: "transcribe",
    };
    if (language && language !== "auto") {
      options.language = language;
    }

    const output = await transcriber(audioData, options);

    // Normalize word-level timestamps
    let words = [];
    if (Array.isArray(output?.chunks) && output.chunks.length > 0) {
      let lastEnd = 0;
      words = output.chunks
        .map((c, idx) => {
          const text = String(c.text || "").trim();
          if (!text) return null;
          const s = Array.isArray(c.timestamp) && typeof c.timestamp[0] === "number" ? c.timestamp[0] : lastEnd;
          const e = Array.isArray(c.timestamp) && typeof c.timestamp[1] === "number" ? c.timestamp[1] : s + 0.4;
          lastEnd = Math.max(s + 0.05, e);
          return {
            id: idx,
            word: text,
            start: Number(Math.max(0, s).toFixed(3)),
            end: Number(lastEnd.toFixed(3)),
            confidence: 0.9,
          };
        })
        .filter(Boolean);
    } else if (output?.text) {
      const tokens = String(output.text).trim().split(/\s+/).filter(Boolean);
      const dur = audioData.length / 16000;
      const step = Math.max(0.25, dur / Math.max(1, tokens.length));
      words = tokens.map((tok, i) => ({
        id: i,
        word: tok,
        start: Number((i * step).toFixed(3)),
        end: Number(((i + 1) * step).toFixed(3)),
        confidence: 0.6,
      }));
    }

    // Group words into karaoke lines
    const lines = [];
    let cur = [];
    const maxW = Math.max(2, Math.min(12, Number(maxWordsPerLine) || 6));
    for (const w of words) {
      if (cur.length && (cur.length >= maxW || w.start - cur[cur.length - 1].end > 1.2)) {
        lines.push({
          id: lines.length,
          start: cur[0].start,
          end: cur[cur.length - 1].end,
          text: cur.map((x) => x.word).join(" "),
          words: cur,
        });
        cur = [];
      }
      cur.push(w);
    }
    if (cur.length) {
      lines.push({
        id: lines.length,
        start: cur[0].start,
        end: cur[cur.length - 1].end,
        text: cur.map((x) => x.word).join(" "),
        words: cur,
      });
    }

    self.postMessage({
      type: "done",
      result: {
        words,
        lines,
        language: language && language !== "auto" ? language : detectScriptFromText(output?.text || ""),
        modelUsed: modelId,
        deviceUsed: chosenDevice,
      },
    });
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err?.message || String(err),
    });
  }
};

function detectScriptFromText(text) {
  if (/[\u0600-\u06FF\u0750-\u077F]/.test(text)) return "ur";
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  return "en";
}
