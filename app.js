import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile, onAuthStateChanged, signOut, deleteUser, EmailAuthProvider, reauthenticateWithCredential } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase, ref, get, set, update, remove, push, onValue, onDisconnect, runTransaction, serverTimestamp, query, orderByValue, limitToLast } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { $, el, sleep, shuffle, randomCode, sha256, errText, button } from "./util.js";
import { firebaseConfig, CLOUD_NAME, AUDIO_PRESET } from "./config.js";

const app = initializeApp(firebaseConfig), auth = getAuth(app), db = getDatabase(app);
const video = $("video"), rvideo = $("rvideo"), hvideo = $("hvideo");
let uid, name = "", code, room, clips = [], unsubs = [], offset = 0, run = 0, busy = false, flowing = false, sources = [], AC, dest;
let cue = false, seenStart, seenPlay, tab = "status", seenChat = 0, page = 0, picked, likes = {}, reels = [], reelAt = 0, signup = false, signing = false;
let order = [];
const cache = {}, gains = new Map();

const say = t => { $("toast").textContent = t; clearTimeout(say.t); say.t = setTimeout(() => $("toast").textContent = "", 4000); };
const fail = e => say(errText(e));
window.onunhandledrejection = e => fail(e.reason);
const R = p => ref(db, p), at = (p = "") => R(`rooms/${code}${p}`);
const now = () => Date.now() + offset;
const online = id => room?.players?.[id]?.online;
const onlineIds = () => Object.keys(room.players || {}).filter(online).sort();
const lead = () => (online(room.host) ? room.host : onlineIds()[0]) === uid;
const roles = (c = room.clip) => Object.keys(c.segments).filter(r => c.segments[r]?.length);
const lines = (src = room) => roles(src.clip).flatMap(r => src.clip.segments[r].map(s => ({ ...s, role: r }))).sort((a, b) => a.startSec - b.startSec);
const roleName = (r, c = room.clip) => c.roleNames?.[r] || "Role " + r.slice(1);
const mine = () => lines().filter(l => room.claims?.[l.role] === uid);

function progress(label, part) {
  $("prog").hidden = !label;
  if (label) { $("progText").textContent = `${label} ${Math.round(part * 100)}%`; $("progBar").value = part; }
}
const upload = (form, onPart) => new Promise((res, rej) => {
  const x = new XMLHttpRequest();
  x.open("POST", `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/video/upload`);
  x.upload.onprogress = e => e.lengthComputable && onPart(e.loaded / e.total);
  x.onload = () => {
    try { const j = JSON.parse(x.responseText); x.status < 300 ? res(j) : rej(new Error("Upload failed: " + j.error?.message)); }
    catch (e) { rej(e); }
  };
  x.onerror = () => rej(new Error("network"));
  x.send(form);
});

// Each video gets one gain node so it can be ducked and exported.
function audio(v = video) {
  if (!AC) { AC = new AudioContext(); dest = AC.createMediaStreamDestination(); }
  if (!gains.has(v)) {
    const g = AC.createGain(); AC.createMediaElementSource(v).connect(g);
    g.connect(AC.destination); g.connect(dest); gains.set(v, g);
  }
  AC.resume(); return gains.get(v);
}
document.addEventListener("click", () => AC?.resume());
onValue(R(".info/serverTimeOffset"), s => offset = s.val() || 0);

// Accounts
const theme = t => { document.documentElement.dataset.theme = t; localStorage.setItem("theme", t); $("btnTheme").textContent = t === "dark" ? "Dark" : "Light"; };
theme(document.documentElement.dataset.theme);
const saveUser = data => update(R("users/" + uid), data);
$("loginMode").onclick = () => {
  signup = !signup; $("loginName").hidden = !signup; $("loginName").required = signup;
  $("loginGo").textContent = signup ? "Create account" : "Sign in";
  $("loginMode").textContent = signup ? "I already have an account" : "Create an account";
};
$("login").onsubmit = async e => {
  e.preventDefault(); audio();
  const email = $("loginEmail").value.trim(), pass = $("loginPass").value, username = $("loginName").value.trim();
  signing = true;
  try {
    if (signup) {
      const { user } = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(user, { displayName: username });
      uid = user.uid;
      await saveUser({ username, email, createdAt: serverTimestamp(), theme: document.documentElement.dataset.theme });
    } else await signInWithEmailAndPassword(auth, email, pass);
  } catch (x) {
    say({ "auth/email-already-in-use": "That email already has an account. Sign in.", "auth/invalid-credential": "Wrong email or password.", "auth/operation-not-allowed": "Turn on Email/Password in Firebase Authentication." }[x.code] || errText(x));
  } finally { signing = false; }
  if (auth.currentUser) enter(auth.currentUser);
};
onAuthStateChanged(auth, user => {
  if (signing) return;
  if (user && !user.isAnonymous) return enter(user);
  if (user) return signOut(auth);
  uid = null; $("login").hidden = false; $("app").hidden = true;
});
async function enter(user) {
  if (!$("app").hidden) return;
  if ((await get(R("dubBans/" + user.uid)).catch(() => null))?.exists()) { await signOut(auth); return say("This account is banned."); }
  uid = user.uid; $("login").hidden = true; $("app").hidden = false;
  const u = (await get(R("users/" + uid)).catch(fail))?.val() || {};
  name = u.username || user.displayName || user.email.split("@")[0];
  if (u.theme) theme(u.theme);
  if (!u.username) saveUser({ username: name, email: user.email, createdAt: serverTimestamp() }).catch(fail);
  try { clips = Object.entries((await get(R("clips"))).val() || {}).map(([id, c]) => ({ ...c, id })).filter(c => c.segments && c.videoUrl); }
  catch (e) { fail(e); }
  unsubs.likes?.(); unsubs.likes = onValue(R("clipLikes"), s => { likes = s.val() || {}; if (!$("clipsView").hidden) grid(); }, fail);
  const q = new URLSearchParams(location.search);
  if (q.get("room")) join(q.get("room").toUpperCase(), "");
  else if (q.get("reel")) openReels(q.get("reel"));
  else view("home");
}
function view(id) {
  for (const v of ["home", "room", "clipsView", "reels", "profile"]) $(v).hidden = v !== id;
  const nav = { home: "btnHome", clipsView: "btnClips", reels: "btnReels", profile: "btnProfile" };
  for (const [v, b] of Object.entries(nav)) $(b).setAttribute("aria-current", v === id ? "page" : "false");
  if (id === "home") feed().catch(fail);
}
// Home: one random dub that plays by itself
let homeId, homeData;
async function feed() {
  const all = Object.entries((await get(R("reels"))).val() || {});
  if ($("home").hidden) return;
  [homeId, homeData] = shuffle(all)[0] || [];
  $("post").hidden = !homeData; $("noPost").hidden = !!homeData;
  if (!homeData) return;
  const by = homeData.postedBy?.[homeData.publisher] || homeData.players?.[homeData.publisher] || "Player";
  person($("hBy"), homeData.publisher, by);
  $("hTitle").textContent = homeData.clip.title || "Untitled";
  $("hOpen").textContent = `♡ ${Object.keys(homeData.likes || {}).length} · ${Object.keys(homeData.comments || {}).length} comments · Open in Reels`;
  hvideo.src = homeData.clip.videoUrl;
  playHome();
}
// Browsers block sound until the first tap, so start muted until then.
function playHome() {
  const tapped = navigator.userActivation?.hasBeenActive;
  hvideo.muted = !tapped; hvideo.loop = false; $("hPlay").hidden = !!tapped;
  if (!tapped) { $("hPlay").textContent = "Tap for dubbed sound"; return void hvideo.play().catch(() => {}); }
  show(0, false, homeData, hvideo).then(() => { $("hPlay").textContent = "Replay"; $("hPlay").hidden = false; })
    .catch(e => { $("hPlay").textContent = "Play"; $("hPlay").hidden = false; fail(e); });
}
$("hPlay").onclick = playHome;
$("hOpen").onclick = hvideo.onclick = () => openReels(homeId);
function person(btn, id, who) {
  btn.replaceChildren(el("i", (who || "?")[0].toUpperCase()), el("b", who));
  btn.onclick = () => openProfile(id, who).catch(fail);
}

// Clips
function grid() {
  const want = +$("fRole").value, sort = $("fSort").value, n = c => Object.keys(likes[c.id] || {}).length;
  const list = clips.filter(c => (!want || roles(c).length === want) && (sort !== "mine" || likes[c.id]?.[uid]));
  list.sort((x, y) => sort === "rand" ? order.indexOf(x.id) - order.indexOf(y.id) : sort === "liked" ? n(y) - n(x) : sort === "az" ? (x.title || "").localeCompare(y.title || "") : (y.createdAt || 0) - (x.createdAt || 0));
  const per = 8, pages = Math.max(1, Math.ceil(list.length / per)); page = Math.max(0, Math.min(page, pages - 1));
  $("grid").replaceChildren(...list.slice(page * per, (page + 1) * per).map(c => {
    const card = el("article", "", "card"), img = c.thumb ? Object.assign(el("img"), { src: c.thumb, alt: "" }) : el("div", "", "nothumb");
    img.onerror = () => img.replaceWith(el("div", "", "nothumb"));
    const mineL = likes[c.id]?.[uid], row = el("div", "", "row");
    row.append(button(`${mineL ? "♥" : "♡"} ${Object.keys(likes[c.id] || {}).length}`, () => set(R(`clipLikes/${c.id}/${uid}`), mineL ? null : true).catch(fail)),
      button("Create Room", () => openCreate(c)));
    card.append(img, el("h3", c.title || "Untitled"), el("p", roles(c).length === 1 ? "1 role, solo" : `${roles(c).length} roles, ${roles(c).length} players`), row);
    return card;
  }));
  if (!list.length) $("grid").textContent = clips.length ? "No clips match this filter." : "No clips yet. An admin needs to upload one.";
  $("pageNo").replaceChildren(...Array.from({ length: pages }, (_, i) => i).filter(i => !i || i === pages - 1 || Math.abs(i - page) < 3).map(i => button(i + 1, () => { page = i; grid(); }, i === page))); $("prev").disabled = !page; $("nextPage").disabled = page >= pages - 1;
}
$("fRole").onchange = $("fSort").onchange = () => { page = 0; grid(); };
$("prev").onclick = () => { page--; grid(); };
$("nextPage").onclick = () => { page++; grid(); };
window.onresize = () => { if (!$("clipsView").hidden) grid(); };
function openCreate(c) {
  picked = c;
  $("crCap").replaceChildren(el("option", roles(c).length));
  $("crCap").disabled = true;
  $("crName").value = `${name}-${1000 + Math.floor(Math.random() * 9000)}`; $("dlgCreate").showModal();
}

// Rooms
async function create({ name: title, pass = "", cap, open }) {
  const { thumb, ...clip } = picked, id = randomCode();
  await set(R("rooms/" + id), { host: uid, name: title, cap, clip, status: "lobby", pass: pass ? await sha256(id + pass) : "", players: { [uid]: { name, online: true } } });
  if (open && !pass) set(R("lobby/" + id), Date.now()).catch(fail);
  enterRoom(id);
}
const full = r => Object.entries(r.players || {}).filter(([id, p]) => id !== uid && p.online).length >= r.cap;
async function join(id, pass) {
  const r = /^[A-Z0-9]{6}$/.test(id) && (await get(R("rooms/" + id))).val();
  if (!r?.clip) { view("home"); return say("Room not found. Check the code."); }
  if (full(r)) { view("home"); return say("That room is full."); }
  if (r.pass && !r.players?.[uid] && r.pass !== await sha256(id + pass)) {
    view("home"); $("jnCode").value = id;
    if (!$("dlgJoin").open) $("dlgJoin").showModal();
    return say(pass ? "Wrong password." : "This room needs a password.");
  }
  $("dlgJoin").close(); enterRoom(id);
}
async function enterRoom(id) {
  await leave(); code = id; seenStart = seenPlay = seenChat = 0; audio(); view("room"); showTab("status");
  history.replaceState(null, "", "?room=" + id);
  await set(at("/players/" + uid), { name, online: true });
  unsubs.push(onValue(R(".info/connected"), async s => {
    if (!s.val()) return;
    await onDisconnect(at(`/players/${uid}/online`)).set(false);
    await update(at("/players/" + uid), { name, online: true });
  }), onValue(at(), s => { room = s.val(); if (room?.clip) return render();
    if (!room && code === id) { stop(); unsubs.forEach(u => u()); unsubs.length = 0; code = null; history.replaceState(null, "", location.pathname); view("home"); say("This room was closed."); } }, fail));
}
async function leave() {
  stop(); unsubs.forEach(u => u()); unsubs.length = 0;
  if (!code) return;
  await onDisconnect(at(`/players/${uid}/online`)).cancel();
  await remove(at("/players/" + uid));
  code = room = null; history.replaceState(null, "", location.pathname);
}
async function go(id) {
  if (code && !confirm("Leave this room?")) return false;
  await leave(); stop(); view(id); return true;
}

// Video helpers
function stop() {
  run++; video.pause(); rvideo.pause(); hvideo.pause(); sources.forEach(s => s.stop()); sources = [];
  gains.forEach(g => { g.gain.cancelScheduledValues(0); g.gain.value = 1; });
  $("sub").textContent = ""; progress(); setCount(""); $("busy").hidden = true; video.parentElement.classList.remove("speak");
}
const seek = (t, v = video) => new Promise(res => {
  const set_ = () => { v.addEventListener("seeked", res, { once: true }); v.currentTime = t; };
  v.readyState ? set_() : v.addEventListener("loadedmetadata", set_, { once: true });
});
const until = (to, id, tick, v = video, src = room) => new Promise(res => (function f() {
  if (id !== run || v.ended || v.currentTime >= to) return res();
  if (v === video) {
    const t = v.currentTime, l = lines().find(x => t >= x.startSec && t < x.endSec);
    $("sub").textContent = ($("subsOn").checked || cue) && l?.text ? `${roleName(l.role)}: ${l.text}` : "";
    v.parentElement.classList.toggle("speak", !!(l && src.recordings?.[l.id] && src.status === "review"));
  }
  tick?.(); requestAnimationFrame(f);
})());
const setCount = t => $("count").textContent = $("count2").textContent = t;
function beep(freq, len) {
  if (!AC) return;
  const o = AC.createOscillator(), g = AC.createGain(), t = AC.currentTime;
  o.frequency.value = freq; g.gain.setValueAtTime(.25, t); g.gain.exponentialRampToValueAtTime(.001, t + len);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + len);
}
async function countdown(end, id) {
  let last;
  while (id === run && now() < end) {
    const left = end - now();
    const n = left <= 3000 ? Math.ceil(left / 1000) : "";
    setCount(n); if (n && n !== last) beep(1200, .06); last = n;
    await sleep(Math.min(left, 100));
  }
  setCount("");
}
async function preview(from, to) {
  stop(); const id = run;
  await seek(from); await video.play(); await until(to, id);
  if (id === run) video.pause();
}
const decode = async res => { if (!res.ok) throw new Error("Audio download failed"); return AC.decodeAudioData(await res.arrayBuffer()); };
// Draws from the peaks saved by the admin page (0-100), so players never download a video just for the waveform.
function wave(line) {
  const g = $("wave").getContext("2d"), all = lines();
  const peaks = room.clip.peaks || [], dur = room.clip.duration || Math.max(...all.map(l => l.endSec));
  const from = line ? line.startSec : 0, span = (line ? line.endSec : dur) - from;
  g.clearRect(0, 0, 1000, 220);
  for (let x = 0; x < 1000; x += 5) {
    const t = from + x / 1000 * span, on = all.some(l => t >= l.startSec && t < l.endSec);
    let peak = on ? .5 : .05; // clips saved before this update have no peaks
    if (peaks.length) {
      const i = Math.min(peaks.length - 1, Math.floor(t / dur * peaks.length));
      const end = Math.max(i + 1, Math.ceil((t + span / 200) / dur * peaks.length));
      peak = Math.max(0, ...peaks.slice(i, end)) / 100;
    }
    g.fillStyle = on ? "#22e4ff" : "#6a6a80"; g.fillRect(x, 110 - peak * 105, 3, peak * 210 + 2);
  }
}

// Recording: watch once, then each of your lines is recorded and uploaded.
async function flow() {
  stop(); const id = run, live = () => id === run;
  let stream; flowing = true; showTab("status"); render();
  try {
    await countdown(room.startAt, id); if (!live()) return;
    $("banner").textContent = "Watch the reel"; await seek(0); await video.play(); await until(Infinity, id); if (!live()) return;
    showTab("roles");
    const todo = mine().filter(l => !room.recordings?.[l.id]);
    if (todo.length) stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    for (const line of todo) {
      if (!live()) return;
      busy = true; render(); wave(line);
      video.muted = false; audio().gain.value = 1; $("banner").textContent = "Recording section";
      $("hint").textContent = `Listen: ${line.text || "improvise"}`;
      await countdown(now() + 3000, id); await seek(line.startSec); if (!live()) return;
      cue = true; await video.play(); await until(line.endSec, id); video.pause(); cue = false;
      await countdown(now() + 3000, id); await seek(line.startSec); if (!live()) return;
      audio().gain.value = 0;
      const opus = "audio/webm;codecs=opus", chunks = [];
      const rec = new MediaRecorder(stream, { audioBitsPerSecond: 16000, ...(MediaRecorder.isTypeSupported(opus) && { mimeType: opus }) });
      rec.ondataavailable = e => chunks.push(e.data);
      beep(880, .25); await sleep(320); if (!live()) return;
      const an = AC.createAnalyser(), mic = AC.createMediaStreamSource(stream), d = new Uint8Array(an.fftSize), g = $("wave").getContext("2d");
      mic.connect(an);
      await video.play(); rec.start(); set(at(`/players/${uid}/rec`), true);
      setCount("REC");
      await until(line.endSec, id, () => {
        an.getByteTimeDomainData(d);
        const p = Math.max(...d.map(v => Math.abs(v - 128))) / 128;
        g.fillStyle = "rgba(200,255,46,.5)"; g.fillRect((video.currentTime - line.startSec) / (line.endSec - line.startSec) * 1000, 110 - p * 105, 5, p * 210 + 2);
      });
      mic.disconnect();
      await new Promise(res => { rec.onstop = res; rec.stop(); });
      if (!live()) return;
      video.pause(); audio().gain.value = 1; setCount("");
      const form = new FormData();
      form.append("file", new Blob(chunks, { type: rec.mimeType })); form.append("upload_preset", AUDIO_PRESET);
      const json = await upload(form, p => live() && progress("Uploading your take", p));
      progress();
      if (!live()) return;
      await set(at("/recordings/" + line.id), json.secure_url);
      runTransaction(R(`users/${uid}/linesDubbed`), n => (n || 0) + 1).catch(fail);
    }
    if (!live()) return;
    await set(at("/done/" + uid), true); showTab("status");
  } catch (e) { fail(e); showTab("status"); }
  finally {
    progress(); cue = false; stream?.getTracks().forEach(t => t.stop()); busy = flowing = false;
    if (code && room) { set(at(`/players/${uid}/rec`), false).catch(fail); render(); }
  }
}

// Review playback and export, used by rooms and reels.
// Takes are stored as recorded. Only a browser that cannot decode that format asks Cloudinary for an MP3.
const take = url => fetch(url).then(decode).catch(e => {
  if (url.endsWith(".mp3")) throw e;
  return fetch(url.replace(/\.\w+$/, ".mp3")).then(decode);
});
async function load(src) {
  const list = lines(src).filter(l => src.recordings?.[l.id]), id = run;
  let ready = 0;
  if (list.length) progress("Preparing audio", 0);
  const takes = await Promise.all(list.map(async line => {
    const url = src.recordings[line.id];
    cache[url] ||= take(url).catch(e => { delete cache[url]; throw e; });
    const buffer = await cache[url];
    if (id === run) progress("Preparing audio", ++ready / list.length);
    return { line, buffer };
  })).finally(() => id === run && progress());
  return takes;
}
async function show(startAt = 0, save = false, src = room, v = video) {
  stop(); const id = run, gain = audio(v);
  const takes = await load(src); await seek(0, v);
  if (v === video) await countdown(startAt, id);
  if (id !== run) return;
  let rec, draw;
  if (save) {
    const c = Object.assign(el("canvas"), { width: v.videoWidth, height: v.videoHeight }), g = c.getContext("2d"), chunks = [];
    draw = () => { g.drawImage(v, 0, 0); progress("Saving video", v.currentTime / v.duration || 0); };
    const out = new MediaStream([...c.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    rec = new MediaRecorder(out, { mimeType: ["video/mp4", "video/webm"].find(t => MediaRecorder.isTypeSupported(t)) });
    rec.ondataavailable = e => chunks.push(e.data);
    rec.onstop = () => {
      if (id !== run) return;
      Object.assign(el("a"), { href: URL.createObjectURL(new Blob(chunks, { type: rec.mimeType })), download: "dub-dub-go." + (rec.mimeType.includes("mp4") ? "mp4" : "webm") }).click();
    };
    say("Saving. Keep this tab open until the clip ends.");
  }
  // Mute the real voices for every dialogue segment, padded, joining short gaps.
  const mute = [];
  for (const l of lines(src)) {
    const a = l.startSec - .35, b = l.endSec + .35, last = mute.at(-1);
    if (last && a - last[1] < 1) last[1] = Math.max(last[1], b); else mute.push([a, b]);
  }
  if (mute[0]?.[0] <= 0) gain.gain.value = 0;
  await v.play(); rec?.start();
  const t0 = AC.currentTime - v.currentTime;
  takes.forEach(({ line, buffer }) => {
    const s = AC.createBufferSource(); s.buffer = buffer; s.connect(AC.destination); s.connect(dest);
    s.start(Math.max(AC.currentTime, t0 + line.startSec), 0, line.endSec - line.startSec); sources.push(s);
  });
  mute.forEach(([a, b]) => {
    gain.gain.setValueAtTime(0, Math.max(0, t0 + a));
    gain.gain.setValueAtTime(1, Math.max(0, t0 + b));
  });
  await until(Infinity, id, draw, v, src);
  rec?.stop();
  if (id !== run) return false;
  progress(); return true;
}

// Game rendering
function playButton(fn, off) {
  const b = button("", fn, off);
  b.className = "play"; b.title = "Play original line"; b.setAttribute("aria-label", b.title);
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z"/></svg>';
  return b;
}
function showTab(t) {
  tab = t;
  document.querySelectorAll("[data-panel]").forEach(p => p.hidden = p.dataset.panel !== t);
  document.querySelectorAll("[data-tab]").forEach(b => b.setAttribute("aria-selected", b.dataset.tab === t));
  if (t === "chat" && room) { seenChat = Object.keys(room.chat || {}).length; document.querySelector('[data-tab="chat"]').classList.remove("dot"); }
}
document.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => showTab(b.dataset.tab));
function render() {
  const { clip, status, claims = {}, recordings = {}, players = {} } = room;
  const all = lines(), host = lead(), review = status === "review";
  if (video.getAttribute("src") !== clip.videoUrl) video.src = clip.videoUrl;
  if (!busy) wave();
  $("roomName").textContent = room.name;
  $("clipTitle").textContent = clip.title || "Untitled";
  const link = /^https?:\/\//i.test(clip.link || "") ? clip.link : "";
  $("clipLink").hidden = !link; if (link) $("clipLink").href = link;
  $("roomCode").textContent = `Room code: ${code}`;
  if (!busy) $("banner").textContent = { lobby: "Waiting for players", recording: flowing ? "Watch the reel" : "Waiting for takes", review: "Playback section" }[status];
  if (!busy) $("hint").textContent = status === "lobby" ? `${onlineIds().length} of ${room.cap} players joined. The round starts when everyone is in.` : review ? "" : `${all.filter(l => recordings[l.id]).length} of ${all.length} lines in`;
  $("players").replaceChildren(...onlineIds().map(id => {
    const own = all.filter(l => claims[l.role] === id), sent = own.filter(l => recordings[l.id]).length;
    const role = roles().filter(r => claims[r] === id).map(r => roleName(r)).join(", ") || "No role";
    const state = players[id].rec ? "recording" : own.length && sent === own.length ? "submitted" : "waiting";
    const li = el("li", "", "pcard " + state);
    li.append(el("b", players[id].name + (id === room.host ? " (host)" : "")), el("span", role, "tag"), Object.assign(el("progress"), { max: own.length || 1, value: sent }), el("small", `${sent}/${own.length} submitted, ${state}`));
    return li;
  }));
  $("strip").replaceChildren(...roles().map((r, i) => {
    const chip = el("div", "", claims[r] === uid ? "mine" : "");
    const openRole = () => { showTab("roles"); $("board").children[i]?.scrollIntoView({ block: "nearest" }); };
    chip.tabIndex = 0; chip.setAttribute("role", "button"); chip.onclick = openRole;
    chip.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openRole(); } };
    chip.append(el("b", roleName(r)), el("div", claims[r] ? players[claims[r]]?.name || "Player left" : "Open"));
    return chip;
  }));
  $("board").replaceChildren(...roles().map(r => {
    const card = el("div", "", "card");
    card.append(el("h3", roleName(r)));
    if (status === "lobby") {
      const take = button(claims[r] === uid ? "Drop role" : "Take role", () => claim(r).catch(fail), claims[r] && claims[r] !== uid && online(claims[r]));
      if (claims[r] !== uid) take.className = "primary";
      card.append(take);
    }
    clip.segments[r].forEach(s => {
      const row = el("div", "", "line");
      row.append(el("span", `${s.text || "No subtitle"}${recordings[s.id] ? " (sent)" : ""}${claims[r] === uid ? " · yours" : ""}`), playButton(() => preview(s.startSec, s.endSec).catch(fail), flowing));
      card.append(row);
    });
    return card;
  }));
  const chat = Object.values(room.chat || {});
  $("chatLog").replaceChildren(...chat.slice(-50).map(m => el("li", `${m.name}: ${m.text}`)));
  if (tab === "chat") seenChat = chat.length;
  document.querySelector('[data-tab="chat"]').classList.toggle("dot", chat.length > seenChat);
  $("start").hidden = !(host && status === "lobby");
  const missing = Math.max(0, room.cap - onlineIds().length);
  $("start").disabled = !!missing; $("start").textContent = missing ? `Waiting for ${missing} more` : "Start round";
  $("resume").hidden = !(status === "recording" && !flowing && mine().some(l => !recordings[l.id]));
  $("force").hidden = !(host && status === "recording");
  $("playAll").hidden = $("next").hidden = !(host && review);
  $("replay").hidden = $("download").hidden = $("publish").hidden = !review;
  $("publish").disabled = !!room.published; $("publish").textContent = room.published ? "Published" : "Publish";

  if (status === "lobby" && flowing) stop();
  if (status === "recording" && room.startAt !== seenStart) {
    seenStart = room.startAt;
    if (room.startAt > now() - 5000) queueMicrotask(flow);
  }
  if (review && room.playAt !== seenPlay) {
    seenPlay = room.playAt;
    queueMicrotask(() => { showTab("status"); if (room.playAt > now() - 2000) show(room.playAt).catch(fail); });
  }
  // The host moves the room between phases.
  if (host && status === "lobby" && onlineIds().length >= room.cap) queueMicrotask(begin);
  const needed = all.filter(l => claims[l.role]);
  if (host && status === "recording" && needed.length && needed.every(l => recordings[l.id])) queueMicrotask(toReview);
}
const claim = async r => {
  const res = await runTransaction(at("/claims/" + r), c => c === uid ? null : (!c || !online(c)) ? uid : undefined);
  if (!res.committed || res.snapshot.val() !== uid) return;
  // One role each: taking a new role frees the old one.
  for (const other of roles()) if (other !== r && room.claims?.[other] === uid) await runTransaction(at("/claims/" + other), c => c === uid ? null : undefined);
};
function begin() {
  if (room?.status !== "lobby" || onlineIds().length < room.cap) return;
  const ids = shuffle(onlineIds()), claims = {};
  const count = i => Object.values(claims).filter(x => x === i).length;
  for (const r of roles()) { const who = room.claims?.[r]; if (ids.includes(who) && !count(who)) claims[r] = who; }
  for (const r of roles()) claims[r] ||= [...ids].sort((a, b) => count(a) - count(b))[0];
  update(at(), { claims, status: "recording", startAt: now() + 3500, recordings: null, done: null }).catch(fail);
}
const toReview = () => room?.status === "recording" && update(at(), { status: "review", playAt: now() + 4000 }).catch(fail);

// Game controls
$("subsOn").checked = localStorage.getItem("subs") !== "0";
$("subsOn").onchange = () => { $("sub").textContent = ""; localStorage.setItem("subs", $("subsOn").checked ? "1" : "0"); };
$("start").onclick = begin;
$("resume").onclick = () => { audio(); flow(); };
$("force").onclick = toReview;
$("playAll").onclick = () => update(at(), { playAt: now() + 4000 });
$("replay").onclick = () => show().catch(fail);
$("download").onclick = () => show(0, true).catch(fail);
$("publish").onclick = async () => {
  const id = `${code}-${Math.round(room.startAt)}`, ids = onlineIds();
  const names = list => Object.fromEntries(list.map(i => [i, room.players?.[i]?.name || "Player"]));
  const { clip, recordings = {}, claims = {} } = room;
  await set(R("reels/" + id), { clip, recordings, players: names(ids), postedBy: names([...new Set(Object.values(claims))]), publisher: uid, createdAt: serverTimestamp() })
    .catch(async e => { if (!(await get(R("reels/" + id))).exists()) throw e; });
  await update(at(), { published: id }); say("Published");
};
$("next").onclick = () => {
  const fit = clips.filter(c => roles(c).length === room.cap), other = fit.filter(c => c.id !== room.clip.id && c.videoUrl !== room.clip.videoUrl);
  if (!fit.length) return say("No other clip fits this number of players.");
  const { thumb, ...clip } = shuffle(other.length ? other : fit)[0];
  update(at(), { clip, claims: null, recordings: null, done: null, published: null, playAt: null, status: "lobby" }).catch(fail);
};
$("chatForm").onsubmit = e => {
  e.preventDefault();
  const text = $("chatText").value.trim();
  if (text) push(at("/chat"), { name, text }).catch(fail);
  $("chatText").value = "";
};
$("btnLeave").onclick = async () => { await leave(); view("home"); };
$("btnShare").onclick = () => share(location.href);
function share(url) {
  const u = encodeURIComponent(url), t = encodeURIComponent("Dub with me on Dub-Dub-Go"), both = `${t}%20${u}`;
  const apps = {
    WhatsApp: `https://wa.me/?text=${both}`, Telegram: `https://t.me/share/url?url=${u}&text=${t}`,
    Messages: `sms:?&body=${both}`, Email: `mailto:?subject=${t}&body=${both}`,
    Facebook: `https://www.facebook.com/sharer/sharer.php?u=${u}`, X: `https://twitter.com/intent/tweet?url=${u}&text=${t}`
  };
  $("shareApps").replaceChildren(...Object.entries(apps).map(([label, href]) => Object.assign(el("a", label), { href, target: "_blank", rel: "noopener" })));
  $("shareUrl").value = url;
  $("shareMore").hidden = !navigator.share;
  $("shareMore").onclick = () => navigator.share({ title: "Dub-Dub-Go", url }).catch(() => {});
  $("dlgShare").showModal();
}
$("shareCopy").onclick = async () => {
  const box = $("shareUrl");
  try { await navigator.clipboard.writeText(box.value); }
  catch { box.select(); if (!document.execCommand("copy")) return; }
  $("dlgShare").close(); say("Link copied");
};

// Home and nav
$("btnHome").onclick = () => go("home");
$("btnClips").onclick = $("btnCreate").onclick = async () => { if (await go("clipsView")) { order = shuffle(clips.map(c => c.id)); page = 0; grid(); } };
$("createForm").onsubmit = e => {
  e.preventDefault(); audio(); $("dlgCreate").close();
  create({ name: $("crName").value.trim(), pass: $("crPass").value, cap: +$("crCap").value, open: $("crPublic").checked }).catch(fail);
};
$("btnSolo").onclick = () => { const solo = clips.filter(c => roles(c).length === 1); if (!solo.length) return say("No single-role clips yet."); audio(); picked = shuffle(solo)[0]; create({ name: name + " solo", cap: 1 }).catch(fail); };
$("btnJoin").onclick = () => $("dlgJoin").showModal();
$("joinForm").onsubmit = e => { e.preventDefault(); audio(); join($("jnCode").value.trim().toUpperCase(), $("jnPass").value).catch(fail); };
$("btnRandom").onclick = async () => {
  audio();
  for (const id of shuffle(Object.keys((await get(query(R("lobby"), orderByValue(), limitToLast(25)))).val() || {}))) {
    const r = (await get(R("rooms/" + id))).val();
    if (r?.status === "lobby" && !r.pass && !full(r) && Object.values(r.players || {}).some(p => p.online)) return enterRoom(id);
  }
  say("No open rooms right now. Create one.");
};
document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => b.closest("dialog").close());

// Reels
const reel = () => reels[reelAt];
let reelSub;
async function openReels(id) {
  if (!await go("reels")) return;
  reels = Object.keys((await get(R("reels"))).val() || {}).reverse();
  reelAt = Math.max(0, reels.indexOf(id)); showReel();
}
function showReel() {
  stop(); reelSub?.(); reels.data = null; $("rDelete").hidden = true;
  $("rPos").textContent = reel() ? `${reelAt + 1} of ${reels.length}` : "";
  if (!reel()) return $("rTitle").textContent = "No reels yet. Finish a round and publish it.";
  reelSub = onValue(R("reels/" + reel()), s => {
    const d = s.val(); if (!d) return;
    const fresh = !reels.data;
    reels.data = d;
    if (rvideo.getAttribute("src") !== d.clip.videoUrl) rvideo.src = d.clip.videoUrl;
    $("rTitle").textContent = d.clip.title || "Untitled";
    $("rDelete").hidden = d.publisher !== uid;
    person($("rAuthor"), d.publisher, d.postedBy?.[d.publisher] || d.players?.[d.publisher] || "Player");
    $("rBy").textContent = "Voices: " + Object.values(d.postedBy || {}).join(", ");
    $("rPlayers").textContent = "Room players: " + Object.values(d.players || {}).join(", ");
    $("rLike").textContent = `${d.likes?.[uid] ? "♥" : "♡"} ${Object.keys(d.likes || {}).length}`;
    const notes = Object.values(d.comments || {});
    $("cmCount").textContent = notes.length;
    $("rComments").replaceChildren(...notes.map(c => {
      const li = el("li"), who = el("button", "", "who"), body = el("div");
      person(who, c.uid, c.name);
      body.append(el("p", c.text), el("small", c.at ? new Date(c.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : ""));
      li.append(who, body); return li;
    }));
    if (!notes.length) $("rComments").append(el("li", "No comments yet. Say something first."));
    $("rComments").scrollTop = $("rComments").scrollHeight;
    if (fresh && autoplay && navigator.userActivation?.hasBeenActive) queueMicrotask(playReel);
  }, fail);
}
$("rDelete").onclick = async () => {
  const id = reel();
  if (!id || !confirm("Delete this post for good?")) return;
  stop(); reelSub?.();
  await remove(R("reels/" + id));
  await runTransaction(R(`rooms/${id.split("-")[0]}/published`), c => c === id ? null : c);
  say("Post deleted"); openProfile();
};
$("btnReels").onclick = () => openReels();
let autoplay = localStorage.getItem("autoplay") === "1";
const step = n => { if (reels.length) { reelAt = (reelAt + n + reels.length) % reels.length; showReel(); } };
const playReel = () => reels.data && show(0, false, reels.data, rvideo)
  .then(done => { if (done && autoplay && !$("reels").hidden) step(1); }).catch(fail);
const autoLabel = () => { $("rAuto").textContent = `Autoplay: ${autoplay ? "on" : "off"}`; $("rAuto").setAttribute("aria-pressed", autoplay); };
autoLabel();
$("rAuto").onclick = () => { autoplay = !autoplay; localStorage.setItem("autoplay", autoplay ? "1" : "0"); autoLabel(); };
$("rNext").onclick = () => step(1);
$("rPrev").onclick = () => step(-1);
$("rPlay").onclick = playReel;
$("rDown").onclick = () => reels.data && show(0, true, reels.data, rvideo).catch(fail);
$("rLike").onclick = () => reel() && set(R(`reels/${reel()}/likes/${uid}`), reels.data.likes?.[uid] ? null : true).catch(fail);
$("rShare").onclick = () => reel() && share(`${location.origin}${location.pathname}?reel=${reel()}`);
$("cmForm").onsubmit = e => {
  e.preventDefault();
  const text = $("cmText").value.trim();
  if (text && reel()) push(R(`reels/${reel()}/comments`), { uid, name, text, at: serverTimestamp() }).catch(fail);
  $("cmText").value = "";
};

// Profile
async function openProfile(id = uid, who = name) {
  const own = id === uid;
  if (!own && code) { if (!confirm("Leave this room?")) return; await leave(); }
  stop(); view("profile");
  $("pfTitle").textContent = who; $("avatar").textContent = who[0].toUpperCase();
  $("btnSettings").hidden = $("bioText").hidden = $("linesStat").hidden = !own; $("pfBack").hidden = !(own && code);
  $("posts").textContent = "Loading";
  const [u, all] = await Promise.all([own ? get(R("users/" + uid)) : null, get(R("reels"))]);
  const me = u?.val() || {}, count = o => Object.keys(o || {}).length;
  const list = Object.entries(all.val() || {}).filter(([, d]) => d.publisher === id || (!own && d.postedBy?.[id])).reverse();
  $("pfBio").value = me.bio || ""; $("bioText").textContent = me.bio || "No bio yet.";
  $("sPosts").textContent = list.length; $("sLines").textContent = me.linesDubbed || 0;
  $("sLikes").textContent = list.reduce((n, [, d]) => n + count(d.likes), 0);
  $("posts").replaceChildren(...list.map(([rid, d]) => {
    const tile = button("", () => openReels(rid));
    tile.append(Object.assign(el("video"), { src: d.clip.videoUrl + "#t=1", muted: true, preload: "metadata" }), el("span", `${d.clip.title || "Untitled"}, ${count(d.likes)} likes`));
    return tile;
  }));
  if (!list.length) $("posts").textContent = "No posts yet.";
}
$("btnSettings").onclick = () => {
  $("pfName").value = name;
  $("pfPlayers").replaceChildren(...(room ? onlineIds().map(i => room.players[i].name) : [name]).map(n => el("li", n)));
  $("drawer").showModal();
};
$("drawer").onclick = e => { if (e.target === $("drawer")) $("drawer").close(); };
$("btnProfile").onclick = () => openProfile().catch(fail);
$("pfBack").onclick = () => { view("room"); render(); };
$("bioForm").onsubmit = async e => {
  e.preventDefault(); const bio = $("pfBio").value.trim();
  await saveUser({ bio }); $("bioText").textContent = bio || "No bio yet."; say("Saved");
};
$("pfForm").onsubmit = async e => {
  e.preventDefault();
  const next = $("pfName").value.trim(); if (!next) return;
  name = next; $("pfTitle").textContent = name; $("avatar").textContent = name[0].toUpperCase();
  await updateProfile(auth.currentUser, { displayName: name }); await saveUser({ username: name });
  if (code) await set(at(`/players/${uid}/name`), name);
  say("Saved");
};
$("btnTheme").onclick = () => { const t = document.documentElement.dataset.theme === "light" ? "dark" : "light"; theme(t); saveUser({ theme: t }).catch(fail); };
$("btnMic").onclick = async () => {
  audio();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const an = AC.createAnalyser(), data = new Uint8Array(an.fftSize);
    AC.createMediaStreamSource(stream).connect(an);
    const timer = setInterval(() => { an.getByteTimeDomainData(data); $("level").value = Math.max(...data.map(v => Math.abs(v - 128))) * 2; }, 80);
    setTimeout(() => { clearInterval(timer); stream.getTracks().forEach(t => t.stop()); $("level").value = 0; }, 5000);
  } catch { say("Allow the microphone, then try again."); }
};
async function exitApp() { await leave(); unsubs.likes?.(); reelSub?.(); $("drawer").close(); stop(); }
$("btnLogout").onclick = async () => { await exitApp(); await signOut(auth); };
$("btnDelete").onclick = () => { $("delPass").value = ""; $("dlgDelete").showModal(); };
$("delForm").onsubmit = async e => {
  e.preventDefault();
  const user = auth.currentUser;
  try { await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, $("delPass").value)); }
  catch (x) { return say(x.code === "auth/invalid-credential" ? "Wrong password." : errText(x)); }
  $("dlgDelete").close(); await exitApp();
  await remove(R("users/" + uid)); await deleteUser(user); say("Account deleted");
};