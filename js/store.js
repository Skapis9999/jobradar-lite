// Everything the visitor enters stays in this browser (localStorage), under the "jrl." prefix.
const P = "jrl.";

export function get(key, fallback = null) {
  try {
    const v = localStorage.getItem(P + key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

export function set(key, value) {
  try {
    localStorage.setItem(P + key, JSON.stringify(value));
  } catch (e) {
    alert("Your browser's storage for this site is full. Delete some jobs you added or results you no longer need.");
    throw e;
  }
}

export function del(key) {
  localStorage.removeItem(P + key);
}

// The API key: this tab only (sessionStorage) unless the visitor ticks "remember on this device".
export function getKey() {
  return sessionStorage.getItem(P + "key") || localStorage.getItem(P + "key") || "";
}

export function setKey(key, remember) {
  sessionStorage.removeItem(P + "key");
  localStorage.removeItem(P + "key");
  if (key) (remember ? localStorage : sessionStorage).setItem(P + "key", key);
}

export function keyRemembered() {
  return !!localStorage.getItem(P + "key");
}

export function clearAll() {
  for (const s of [localStorage, sessionStorage]) {
    for (const k of Object.keys(s)) if (k.startsWith(P)) s.removeItem(k);
  }
}

export const settings = () => ({ model: "claude-opus-5-5", research: true, ...get("settings", {}) });
export const docs = () => ({ cv: "", letters: "", wishes: "", rules: "", ...get("docs", {}) });
export const result = (jobId) => get("result." + jobId, {});
export const saveResult = (jobId, r) => set("result." + jobId, r);
export const customJobs = () => get("custom", []);
