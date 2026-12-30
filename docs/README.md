# KaraokeMaker Web — Static GitHub Pages Edition

A **100% browser-based** karaoke video maker requiring **no Python backend, no Node.js server, and no cloud rendering server**.

## Architecture (All Client-Side)
- **Audio Analysis & Resampling:** Web Audio API (`AudioContext` + `OfflineAudioContext` → 16 kHz mono PCM + mini waveform)
- **AI Transcription:** Transformers.js (`@huggingface/transformers`) running inside a Web Worker (`whisper-worker.js`) with **WebGPU acceleration** when available and automatic **WASM CPU fallback**. Models download once from HuggingFace CDN and cache inside the browser; audio never leaves the user's device.
- **Rendering & Export:** HTML5 `<canvas>` (native browser HarfBuzz/DirectWrite shaping for Urdu RTL Nastaliq, Hindi Devanagari, and English) + `MediaRecorder` + Web Audio API `createMediaStreamDestination()` for synchronized audio.
  - Exports real **MP4** when the browser supports `video/mp4` (e.g., Chrome/Edge 126+, Safari).
  - Honestly falls back to **WebM** on browsers without MP4 `MediaRecorder` support.
- **Presets:** Built-in presets loaded from static `./presets/presets.json` (15 built-in + `Royal Urdu`). Custom presets are persisted locally in `localStorage` with full **Create / Edit / Duplicate / Delete / Import JSON / Export JSON**.

## Honest Browser Limitations (No Backend)
- **FFmpeg.wasm multi-threading:** GitHub Pages does not send COOP/COEP headers (`Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy`), so `SharedArrayBuffer` is disabled by default. Rather than shipping a broken multi-threaded `ffmpeg.wasm`, this app uses **native Canvas + Web Audio + MediaRecorder** which works out of the box on GitHub Pages with real-time audio sync and zero COOP/COEP hacks.
- **Export speed:** `MediaRecorder` captures in real time (a 30-second song takes ~30 seconds to export). Keep the tab open during export.
- **Large videos & mobile:** Very large videos or low-RAM mobile devices may hit memory limits. Use **Low-Resource Mode (720p, 24 FPS)** and `whisper-tiny` on constrained devices.
- **URL downloads:** Fetching third-party video links (e.g., YouTube) is blocked by browser CORS policies without a backend server; upload local files instead.

## Deploy to GitHub Pages (Free, 2 Minutes)
1. Initialize a Git repo (or push this folder to a GitHub repository):
   ```bash
   git init
   git add docs/
   git commit -m "Add static KaraokeMaker Web app"
   git branch -M main
   git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO>.git
   git push -u origin main
   ```
2. On GitHub, go to **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **Deploy from a branch**.
4. Select branch **`main`** and folder **`/docs`**, then click **Save**.
5. Wait ~1 minute — your app will be live at `https://<YOUR_USERNAME>.github.io/<YOUR_REPO>/`!
