// Browser capability detector — NEVER assumes or fakes codec/feature support.

export async function detectCapabilities() {
  const result = {
    webAudio: typeof (window.AudioContext || window.webkitAudioContext) === "function",
    webCodecs: typeof window.VideoEncoder === "function" && typeof window.VideoFrame === "function",
    mediaRecorder: typeof window.MediaRecorder === "function",
    webGPU: false,
    webGPUAdapter: null,
    crossOriginIsolated: !!window.crossOriginIsolated,
    sharedArrayBuffer: typeof window.SharedArrayBuffer === "function",
    localStorage: false,
    indexedDB: typeof window.indexedDB === "object",
    deviceMemoryGB: navigator.deviceMemory || null,
    hardwareConcurrency: navigator.hardwareConcurrency || null,
    isMobile: /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || ""),
    mp4MimeType: null,
    webmMimeType: null,
    bestExportMime: null,
    bestExportExt: "webm",
    recommendLowResource: false,
  };

  // localStorage check
  try {
    const k = "__km_test__";
    localStorage.setItem(k, "1");
    localStorage.removeItem(k);
    result.localStorage = true;
  } catch (_) {}

  // WebGPU adapter check
  if (navigator.gpu && typeof navigator.gpu.requestAdapter === "function") {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        result.webGPU = true;
        result.webGPUAdapter = adapter.info?.description || adapter.info?.vendor || "Available";
      }
    } catch (_) {}
  }

  // Real MediaRecorder MIME probing
  if (result.mediaRecorder && typeof MediaRecorder.isTypeSupported === "function") {
    const mp4Candidates = [
      'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
      'video/mp4;codecs="avc1.4D401E,mp4a.40.2"',
      "video/mp4;codecs=avc1,mp4a",
      "video/mp4",
    ];
    for (const m of mp4Candidates) {
      if (MediaRecorder.isTypeSupported(m)) {
        result.mp4MimeType = m;
        break;
      }
    }
    const webmCandidates = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ];
    for (const m of webmCandidates) {
      if (MediaRecorder.isTypeSupported(m)) {
        result.webmMimeType = m;
        break;
      }
    }
    if (result.mp4MimeType) {
      result.bestExportMime = result.mp4MimeType;
      result.bestExportExt = "mp4";
    } else if (result.webmMimeType) {
      result.bestExportMime = result.webmMimeType;
      result.bestExportExt = "webm";
    }
  }

  result.recommendLowResource = Boolean(
    result.isMobile || (result.deviceMemoryGB && result.deviceMemoryGB <= 8)
  );

  return result;
}
