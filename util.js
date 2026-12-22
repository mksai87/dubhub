export const $ = id => document.getElementById(id);
export const el = (tag, text = "", cls = "") => Object.assign(document.createElement(tag), { textContent: text, className: cls });
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const shuffle = list => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
export const randomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), n => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[n % 32]).join("");
// Client-side room password check only. The room record is readable by any signed-in user.
export async function sha256(text) {
  if (!crypto.subtle) return btoa(unescape(encodeURIComponent(text)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
export function errText(e) {
  const m = String(e?.code || e?.message || e);
  if (/permission/i.test(m)) return "Blocked by the database rules. Update the rules and try again.";
  if (/network/i.test(m)) return "Network problem. Check your connection.";
  return e?.message || m;
}
export const button = (text, fn, off) => Object.assign(el("button", text), { type: "button", onclick: fn, disabled: !!off });