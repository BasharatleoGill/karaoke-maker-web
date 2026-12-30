// Browser-only Preset Store:
// - Built-in presets loaded from static ./presets/presets.json (available to every visitor)
// - Custom user presets persisted locally in localStorage (with JSON import/export)

const STORAGE_KEY = "karaoke_maker_user_presets_v1";
const LAST_USED_KEY = "karaoke_maker_last_preset_v1";

export const SUPPORTED_KEYS = [
  "aspect_ratio", "video_bg_mode", "fit_mode", "dark_opacity", "bg_color",
  "upcoming_color", "current_color", "sung_color", "outline_color",
  "outline_width", "shadow_depth", "font_family", "font_family_ur",
  "font_family_hi", "font_family_en", "font_size", "bold", "text_align",
  "vertical_position", "margin_v", "line_spacing", "highlight_mode",
  "fps_mode", "fps", "description",
];

export class PresetStore {
  constructor() {
    this.builtin = {};
    this.custom = {};
    this.lastUsed = null;
  }

  async init() {
    // Load static built-in presets
    try {
      const res = await fetch("./presets/presets.json", { cache: "no-cache" });
      const data = await res.json();
      const raw = data.presets || {};
      for (const [k, v] of Object.entries(raw)) {
        this.builtin[k] = { ...v, builtin: true };
      }
      this.lastUsed = data.last_used || null;
    } catch (err) {
      console.warn("Could not fetch built-in presets.json:", err);
    }

    // Load custom user presets from localStorage
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) this.custom = JSON.parse(saved) || {};
      const last = localStorage.getItem(LAST_USED_KEY);
      if (last) this.lastUsed = last;
    } catch (_) {}
  }

  _persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.custom));
      if (this.lastUsed) localStorage.setItem(LAST_USED_KEY, this.lastUsed);
    } catch (err) {
      console.warn("localStorage save failed:", err);
    }
  }

  getAll() {
    return { ...this.builtin, ...this.custom };
  }

  names() {
    return Object.keys(this.getAll());
  }

  get(name) {
    if (name in this.custom) return { ...this.custom[name] };
    if (name in this.builtin) return { ...this.builtin[name] };
    return null;
  }

  isBuiltin(name) {
    return name in this.builtin && !(name in this.custom);
  }

  setLastUsed(name) {
    if (this.get(name)) {
      this.lastUsed = name;
      this._persist();
    }
  }

  _clean(settings) {
    const out = {};
    for (const k of SUPPORTED_KEYS) {
      if (k in settings && settings[k] !== undefined) out[k] = settings[k];
    }
    return out;
  }

  save(name, settings, description = "") {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("Preset name cannot be empty.");
    this.custom[cleanName] = {
      ...this._clean(settings),
      description: description || settings.description || "Custom local preset",
      builtin: false,
    };
    this.lastUsed = cleanName;
    this._persist();
    return cleanName;
  }

  duplicate(srcName, newName) {
    const src = this.get(srcName);
    if (!src) throw new Error(`Preset "${srcName}" not found.`);
    return this.save(newName, src, `Copy of ${srcName}. ${src.description || ""}`.trim());
  }

  delete(name) {
    if (!(name in this.custom)) {
      throw new Error("Built-in presets cannot be deleted (you can duplicate and customize them).");
    }
    delete this.custom[name];
    if (this.lastUsed === name) {
      this.lastUsed = this.names()[0] || null;
    }
    this._persist();
  }

  exportJSON(onlyCustom = false) {
    const payload = {
      app: "KaraokeMaker-Web",
      version: 1,
      exported_at: new Date().toISOString(),
      presets: onlyCustom ? this.custom : this.getAll(),
    };
    return JSON.stringify(payload, null, 2);
  }

  importJSON(jsonText) {
    const parsed = JSON.parse(jsonText);
    const incoming = parsed.presets && typeof parsed.presets === "object" ? parsed.presets : parsed;
    if (!incoming || typeof incoming !== "object") {
      throw new Error("Invalid preset JSON format.");
    }
    let count = 0;
    for (const [name, settings] of Object.entries(incoming)) {
      if (!name || typeof settings !== "object") continue;
      this.custom[name] = {
        ...this._clean(settings),
        description: settings.description || "Imported preset",
        builtin: false,
      };
      count++;
    }
    this._persist();
    return count;
  }
}
