import { marked } from "../vendor/marked.js";
import DOMPurify from "../vendor/purify.js";
import * as store from "./store.js";
import { readFile } from "./docs.js";
import { MODELS, testKey, scoreFit, writeCV, reviseCV, writeLetter, letterWarnings } from "./llm.js";
import { esc, cvHTML, letterHTML, measure, printPage } from "./cv.js";

const $ = (sel, el = document) => el.querySelector(sel);
const REGIONS = { nl: "Netherlands", abroad: "BE / DE / remote EU", other: "Elsewhere", unknown: "Location unclear" };
const LEVELS = { senior: "Senior+", phd: "PhD / postdoc", academic: "Academic", intern: "Internship", student: "Student / thesis",
  graduate: "Graduate / trainee", junior: "Junior" };
const PAGE = 100;

let jobs = [], byId = new Map(), shown = PAGE, selected = null, generated = "", loaded = false;
const busy = new Map(); // job id -> what is running

// ---------------------------------------------------------------- data

async function loadJobs() {
  let data = { fields: [], jobs: [] };
  try {
    data = await (await fetch("data/jobs.json")).json();
  } catch {
    toast("Could not load the job list. You can still add jobs yourself.");
  }
  generated = data.generated || "";
  const f = data.fields;
  const listed = data.jobs.map((row) => Object.fromEntries(f.map((k, i) => [k, row[i]])));
  const custom = store.customJobs().map((j) => ({ ...j, custom: true }));
  jobs = [...custom, ...listed];
  byId = new Map(jobs.map((j) => [String(j.id), j]));
  loaded = true;
}

async function description(job) {
  if (job.description != null) return job.description;
  const r = await fetch(`data/desc/${encodeURIComponent(job.id)}.md`);
  if (!r.ok) throw new Error("This ad's text is no longer available. Open the original ad and use Add job to paste it.");
  job.description = await r.text();
  return job.description;
}

// ---------------------------------------------------------------- job list

const DEFAULT_HIDE = ["academic"];

function initHide() {
  const hide = new Set(store.get("hide", DEFAULT_HIDE));
  for (const c of document.querySelectorAll(".f-hide")) c.checked = hide.has(c.value);
}

function filters() {
  return {
    q: $("#f-q").value.trim().toLowerCase(),
    region: $("#f-region").value,
    hide: new Set([...document.querySelectorAll(".f-hide:checked")].map((c) => c.value)),
    mine: $("#f-mine").checked,
    sort: $("#f-sort").value,
  };
}

function matches(j, f) {
  if (f.region && j.region !== f.region && !j.custom) return false;
  if (j.level && f.hide.has(j.level)) return false;
  if (f.hide.has("dutch") && j.dutch) return false;
  if (f.hide.has("academic") && (j.academic || j.level === "phd")) return false;
  if (f.mine && !j.custom && !Object.keys(store.result(j.id)).length) return false;
  if (f.q) {
    const hay = `${j.title} ${j.company} ${j.city} ${j.country}`.toLowerCase();
    if (!f.q.split(/\s+/).every((w) => hay.includes(w))) return false;
  }
  return true;
}

function renderList() {
  if (!loaded) {
    $("#job-list").innerHTML = `<li class="empty">Loading jobs…</li>`;
    return;
  }
  const f = filters();
  let list = jobs.filter((j) => matches(j, f));
  if (f.sort === "fit") {
    const s = (j) => store.result(j.id).score?.fit_score ?? -1;
    list = list.slice().sort((a, b) => s(b) - s(a));
  }
  const n = f.hide.size;
  $("#f-hidden").textContent = n ? `(${n} hidden)` : "";
  $("#f-count").textContent = `${list.length} jobs` + (generated ? ` · list updated ${generated}` : "");
  $("#job-list").innerHTML = list.slice(0, shown).map((j) => {
    const r = store.result(j.id);
    const badges = [
      r.score ? `<span class="badge score s${Math.floor(r.score.fit_score / 20)}">${r.score.fit_score}</span>` : "",
      r.cv ? `<span class="badge ready" title="CV ready">CV</span>` : "",
      j.custom ? `<span class="badge">added</span>` : "",
      j.level ? `<span class="badge muted">${esc(LEVELS[j.level] || j.level)}</span>` : "",
      j.academic && j.level !== "phd" ? `<span class="badge muted">Academic</span>` : "",
      j.dutch ? `<span class="badge muted">Dutch</span>` : "",
    ].join("");
    return `<li><button class="job${String(j.id) === String(selected) ? " active" : ""}" data-id="${esc(j.id)}">
      <span class="job-title">${esc(j.title)}</span>
      <span class="job-meta">${[j.company, place(j), j.posted].filter(Boolean).map(esc).join(" · ")}</span>
      <span class="badges">${badges}</span></button></li>`;
  }).join("") || `<li class="empty">No jobs match these filters.</li>`;
  $("#more").hidden = list.length <= shown;
}

const place = (j) => [titleCase(j.city), j.country].filter(Boolean).join(", ") || REGIONS[j.region] || "";
const titleCase = (s) => (s || "").replace(/\b\w/g, (c) => c.toUpperCase());

// ---------------------------------------------------------------- job detail

function select(id) {
  selected = id;
  const job = byId.get(String(id));
  document.body.classList.toggle("show-detail", !!job);
  renderList();
  if (!job) {
    $("#detail").innerHTML = `<div class="placeholder"><p>Pick a job on the left, or <button class="link" data-act="add">add one you found yourself</button>.</p></div>`;
    return;
  }
  renderDetail(job);
}

function renderDetail(job) {
  const r = store.result(job.id);
  const running = busy.get(String(job.id));
  const s = store.settings();
  $("#detail").innerHTML = `
    <button class="back link" data-act="back">← All jobs</button>
    <h2>${esc(job.title)}</h2>
    <p class="meta">${[esc(job.company), esc(place(job)), job.posted ? "posted " + esc(job.posted) : "",
      job.url ? `<a href="${esc(job.url)}" target="_blank" rel="noopener noreferrer">Open the original ad ↗</a>` : ""]
      .filter(Boolean).join(" · ")}</p>
    <div class="actions">
      <button data-act="score" ${running ? "disabled" : ""}>${r.score ? "Score my fit again" : "Score my fit"}</button>
      <button class="primary" data-act="cv" ${running ? "disabled" : ""}>${r.cv ? "Write CV + letter again" : "Write CV + letter"}</button>
      <label class="inline"><input type="checkbox" id="short-letter" ${r.letter?.short ? "checked" : ""}> short motivation (120-200 words, for a form) instead of a letter</label>
      ${job.custom ? `<button class="link danger" data-act="delete">Delete this job</button>` : ""}
    </div>
    <p class="hint">Uses ${esc((MODELS.find((m) => m.id === s.model) || MODELS[0]).label.split(":")[0])} with your API key${r.cost ? ` · spent on this job so far: about $${r.cost.toFixed(2)}` : ""}.</p>
    <div id="status" class="status" ${running ? "" : "hidden"}>${esc(running || "")}</div>
    <div id="out-score">${scoreHTML(r.score)}</div>
    <div id="out-cv"></div>
    <div id="out-letter"></div>
    <details class="ad" ${r.cv ? "" : "open"}><summary>Job ad</summary><div id="ad-text" class="ad-text">Loading…</div></details>`;
  renderCV(job, r);
  renderLetter(job, r);
  description(job).then((text) => {
    if (String(selected) !== String(job.id)) return;
    $("#ad-text").innerHTML = DOMPurify.sanitize(marked.parse(text), PURIFY);
  }).catch((e) => { $("#ad-text").textContent = e.message; });
}

const PURIFY = { FORBID_TAGS: ["img", "style", "form", "input", "button", "iframe", "svg"], FORBID_ATTR: ["style"] };
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

function scoreHTML(s) {
  if (!s) return "";
  const li = (xs) => (xs || []).map((x) => `<li>${esc(x)}</li>`).join("");
  return `<section class="card"><h3>Fit <span class="badge score s${Math.floor(s.fit_score / 20)}">${s.fit_score}</span>
      <span class="muted small">seniority: ${esc(String(s.seniority_fit).replace("_", " "))}</span></h3>
    <p>${esc(s.why_fit)}</p>
    <div class="cols">
      <div><h4>Matches</h4><ul>${li(s.must_have_match) || "<li>none</li>"}</ul></div>
      <div><h4>Gaps</h4><ul>${li(s.gaps) || "<li>none</li>"}</ul></div>
    </div>
    ${(s.red_flags || []).length ? `<h4>Red flags</h4><ul>${li(s.red_flags)}</ul>` : ""}
    ${s.angle ? `<p class="muted"><b>Letter angle:</b> ${esc(s.angle)}</p>` : ""}</section>`;
}

function renderCV(job, r) {
  const el = $("#out-cv");
  if (!r.cv) { el.innerHTML = ""; return; }
  const fit = r.cv.fit;
  const fitText = !fit ? "" : fit.ratio > 1.005
    ? `<span class="warn">Does not fit on one page (about ${fit.lines} lines too long). Ask for a shorter version below.</span>`
    : fit.ratio < 0.85
      ? `<span class="warn">Fits on one page, but only ${Math.round(fit.ratio * 100)}% full.</span>`
      : `<span class="ok">Fits on one page (${Math.round(fit.ratio * 100)}% full).</span>`;
  const n = r.cv.cv.notes || {};
  const li = (xs, f = esc) => (xs || []).map((x) => `<li>${f(x)}</li>`).join("") || "<li>none</li>";
  el.innerHTML = `<section class="card"><h3>Tailored CV</h3>
    <p>${fitText}</p>
    <div class="preview"><div class="scaler">${cvHTML(r.cv.cv)}</div></div>
    <div class="actions">
      <button class="primary" data-act="cv-pdf">Download PDF</button>
      <span class="hint">In the print window choose “Save as PDF”, paper A4, margins none (or default).</span>
    </div>
    <form class="revise" data-act="cv-revise"><input name="q" placeholder="Change something, e.g. “drop the second project” or “more about Python”" required>
      <button ${busy.get(String(job.id)) ? "disabled" : ""}>Revise CV</button></form>
    <details><summary>Notes for you (not on the CV)</summary>
      <p><b>Aimed at:</b> ${esc(n.archetype)}</p>
      <h4>Requirement → your evidence</h4><ul>${li(n.requirement_evidence, (x) => `${esc(x.requirement)} → ${esc(x.evidence)}`)}</ul>
      <h4>Job titles changed</h4><ul>${li(n.titles_changed, (x) => `${esc(x.original)} → ${esc(x.used)}`)}</ul>
      <h4>Gaps (left out on purpose)</h4><ul>${li(n.gaps)}</ul>
      <h4>Left out of this CV</h4><ul>${li(n.dropped)}</ul>
      <h4>Questions that would make it stronger</h4><ul>${li(n.open_questions)}</ul>
    </details></section>`;
  scalePreview(el);
}

function renderLetter(job, r) {
  const el = $("#out-letter");
  if (!r.letter) { el.innerHTML = ""; return; }
  const { words, warnings } = letterWarnings(r.letter.letter, r.letter.short);
  el.innerHTML = `<section class="card"><h3>${r.letter.short ? "Short motivation" : "Motivation letter"}
      <span class="muted small">${words} words</span></h3>
    ${warnings.length ? `<p class="warn">Check: ${warnings.map(esc).join("; ")}</p>` : ""}
    <textarea id="letter-text" rows="18">${esc(r.letter.letter)}</textarea>
    <div class="actions">
      <button data-act="letter-copy">Copy</button>
      ${r.letter.short ? "" : `<button class="primary" data-act="letter-pdf">Download PDF</button>`}
      <span class="hint">Edits you make here are saved.</span>
    </div>
    <form class="revise" data-act="letter-revise"><input name="q" placeholder="Change something, e.g. “more about their robotics work”" required>
      <button ${busy.get(String(job.id)) ? "disabled" : ""}>Revise letter</button></form>
    ${r.letter.notes ? `<details><summary>Notes for you (sources, choices)</summary><pre class="notes">${esc(r.letter.notes)}</pre></details>` : ""}
  </section>`;
}

function scalePreview(container) {
  const wrap = container.querySelector(".preview");
  const page = wrap?.querySelector(".page");
  if (!page) return;
  const scale = Math.min(1, wrap.clientWidth / page.offsetWidth);
  wrap.querySelector(".scaler").style.transform = `scale(${scale})`;
  wrap.style.height = page.offsetHeight * scale + "px";
}

// Measure a CV at full size, off-screen.
function measureCV(cv) {
  const box = document.createElement("div");
  box.className = "measure";
  box.innerHTML = cvHTML(cv);
  document.body.appendChild(box);
  const m = measure(box.querySelector(".page"));
  box.remove();
  return m;
}

// ---------------------------------------------------------------- actions

function needSetup() {
  const d = store.docs();
  if (!store.getKey()) { location.hash = "#settings"; toast("First add your Anthropic API key."); return null; }
  if (d.cv.trim().length < 200) { location.hash = "#docs"; toast("First add your CV under My documents."); return null; }
  return d;
}

async function run(job, label, fn) {
  const id = String(job.id);
  busy.set(id, label);
  if (String(selected) === id) renderDetail(job);
  try {
    await fn((msg) => {
      busy.set(id, msg);
      if (String(selected) === id) { const s = $("#status"); if (s) { s.hidden = false; s.textContent = msg; } }
    });
  } catch (e) {
    toast(e.message || String(e), true);
  } finally {
    busy.delete(id);
    if (String(selected) === id) renderDetail(job);
    renderList();
  }
}

function addCost(r, c) { r.cost = (r.cost || 0) + (c || 0); }

async function doScore(job) {
  const d = needSetup();
  if (!d) return;
  await run(job, "Scoring your fit… (10-30 seconds)", async () => {
    const full = { ...job, description: await description(job) };
    const s = await scoreFit(full, d);
    const r = store.result(job.id);
    r.score = s;
    addCost(r, s.cost);
    store.saveResult(job.id, r);
  });
}

async function fitToPage(full, d, res, status) {
  for (let round = 1; round <= 2; round++) {
    const m = measureCV(res.cv);
    res.fit = m;
    let instruction = "";
    if (m.ratio > 1.005) {
      instruction = `The CV overflows the A4 page by about ${Math.max(1, m.lines)} lines. Shorten it so it fits on ` +
        "one page: cut or merge the content that matters least for this job first; keep the strongest evidence " +
        "for the posting's top requirements.";
    } else if (m.ratio < 0.85) {
      instruction = `The CV fills only ${Math.round(m.ratio * 100)}% of the page (about ${-m.lines} empty lines ` +
        "at the bottom). Fill the page by adding back the most relevant true content for this job from the " +
        "candidate's CV (a bullet, a project or a skills row). Do not invent anything.";
    } else return;
    status(`Making it fit one page (round ${round} of 2)…`);
    const r = await reviseCV(full, d, res.cv, instruction);
    res.cv = r.cv;
    res.cost += r.cost;
  }
  res.fit = measureCV(res.cv);
}

async function doCV(job) {
  const d = needSetup();
  if (!d) return;
  const short = $("#short-letter")?.checked;
  await run(job, "Writing your CV… (about 1-2 minutes)", async (status) => {
    const full = { ...job, description: await description(job) };
    const res = await writeCV(full, d);
    await fitToPage(full, d, res, status);
    let r = store.result(job.id);
    r.cv = { cv: res.cv, fit: res.fit };
    addCost(r, res.cost);
    store.saveResult(job.id, r);
    if (String(selected) === String(job.id)) renderCV(job, r);
    status(store.settings().research ? "Researching the company and writing the letter… (1-2 minutes)"
      : "Writing the letter… (about a minute)");
    const l = await writeLetter(full, d, res.cv, { short });
    r = store.result(job.id);
    r.letter = l;
    addCost(r, l.cost);
    store.saveResult(job.id, r);
  });
}

async function doReviseCV(job, instruction) {
  const d = needSetup();
  if (!d) return;
  await run(job, "Revising your CV…", async (status) => {
    const full = { ...job, description: await description(job) };
    const r = store.result(job.id);
    const res = await reviseCV(full, d, r.cv.cv, instruction);
    await fitToPage(full, d, res, status);
    r.cv = { cv: res.cv, fit: res.fit };
    addCost(r, res.cost);
    store.saveResult(job.id, r);
  });
}

async function doReviseLetter(job, instruction) {
  const d = needSetup();
  if (!d) return;
  await run(job, "Revising your letter…", async () => {
    const full = { ...job, description: await description(job) };
    const r = store.result(job.id);
    const l = await writeLetter(full, d, r.cv?.cv, { short: r.letter.short, instruction, previous: r.letter.letter });
    r.letter = l;
    addCost(r, l.cost);
    store.saveResult(job.id, r);
  });
}

const fileName = (job, what) => {
  const name = store.result(job.id).cv?.cv?.name || "CV";
  return `${name} - ${what} - ${job.company}`.replace(/[\\/:*?"<>|]+/g, " ");
};

// ---------------------------------------------------------------- add job

function openAdd() {
  $("#add-form").reset();
  $("#add-dialog").showModal();
}

function saveAdd(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  const url = String(f.get("url") || "").trim();
  const job = {
    id: "c" + Date.now(), title: f.get("title").trim(), company: f.get("company").trim(),
    city: f.get("location").trim(), country: "", region: "", level: "", dutch: 0,
    url: /^https?:\/\//i.test(url) ? url : "", posted: new Date().toISOString().slice(0, 10),
    description: f.get("ad").trim(),
  };
  store.set("custom", [job, ...store.customJobs()]);
  $("#add-dialog").close();
  jobs.unshift({ ...job, custom: true });
  byId.set(job.id, jobs[0]);
  location.hash = "#jobs";
  select(job.id);
}

function deleteJob(job) {
  if (!confirm(`Delete “${job.title}” and its CV, letter and score?`)) return;
  store.set("custom", store.customJobs().filter((j) => j.id !== job.id));
  store.del("result." + job.id);
  jobs = jobs.filter((j) => j.id !== job.id);
  byId.delete(String(job.id));
  select(null);
}

// ---------------------------------------------------------------- documents + settings

function initDocs() {
  const d = store.docs();
  for (const k of ["cv", "letters", "wishes", "rules"]) {
    const ta = $("#doc-" + k);
    ta.value = d[k];
    ta.addEventListener("input", debounce(() => { saveDocs(); }, 400));
  }
  for (const k of ["cv", "letters"]) {
    $("#file-" + k).addEventListener("change", async (e) => {
      const files = [...e.target.files];
      const ta = $("#doc-" + k);
      const st = $("#st-" + k);
      try {
        st.textContent = "Reading…";
        const texts = [];
        for (const f of files) texts.push(await readFile(f));
        const joined = texts.join("\n\n-----\n\n");
        ta.value = k === "letters" && ta.value.trim() ? ta.value.trim() + "\n\n-----\n\n" + joined : joined;
        saveDocs();
        st.textContent = `Read ${files.map((f) => f.name).join(", ")}. Check the text below and fix anything that came out garbled.`;
      } catch (err) {
        st.textContent = "Could not read the file: " + err.message;
      }
      e.target.value = "";
    });
  }
}

function saveDocs() {
  store.set("docs", Object.fromEntries(["cv", "letters", "wishes", "rules"].map((k) => [k, $("#doc-" + k).value])));
  $("#st-saved").textContent = "Saved in this browser.";
  banner();
}

function initSettings() {
  const s = store.settings();
  $("#set-model").innerHTML = MODELS.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join("");
  $("#set-model").value = s.model;
  $("#set-research").checked = s.research;
  $("#set-key").value = store.getKey();
  $("#set-remember").checked = store.keyRemembered();
  const saveSettings = () => store.set("settings", { model: $("#set-model").value, research: $("#set-research").checked });
  $("#set-model").addEventListener("change", saveSettings);
  $("#set-research").addEventListener("change", saveSettings);
  const saveKey = () => { store.setKey($("#set-key").value.trim(), $("#set-remember").checked); banner(); };
  $("#set-key").addEventListener("change", saveKey);
  $("#set-remember").addEventListener("change", saveKey);
  $("#set-test").addEventListener("click", async () => {
    saveKey();
    $("#st-key").textContent = "Checking…";
    try {
      await testKey();
      $("#st-key").textContent = "✓ Your key works with this model.";
    } catch (e) {
      $("#st-key").textContent = "✗ " + e.message;
    }
  });
  $("#set-clear").addEventListener("click", () => {
    if (!confirm("Delete your API key, documents, added jobs, scores, CVs and letters from this browser?")) return;
    store.clearAll();
    location.reload();
  });
}

function banner() {
  const steps = [];
  if (!store.getKey()) steps.push(`<a href="#settings">add your Anthropic API key</a>`);
  if (store.docs().cv.trim().length < 200) steps.push(`<a href="#docs">add your CV</a>`);
  $("#banner").innerHTML = steps.length
    ? `To get started, ${steps.join(" and ")}. Everything stays in your browser. <a href="#about">How it works</a>` : "";
  $("#banner").hidden = !steps.length;
}

// ---------------------------------------------------------------- misc

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

function toast(msg, error = false) {
  const t = document.createElement("div");
  t.className = "toast" + (error ? " error" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), error ? 9000 : 5000);
}

function route() {
  const h = location.hash.replace(/^#/, "") || "jobs";
  const view = ["jobs", "docs", "settings", "about"].includes(h) ? h : "jobs";
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== "view-" + view;
  for (const a of document.querySelectorAll("nav a")) a.classList.toggle("active", a.getAttribute("href") === "#" + view);
  window.scrollTo(0, 0);
}

async function main() {
  initDocs();
  initSettings();
  banner();
  window.addEventListener("hashchange", route);
  route();
  initHide();
  const refresh = () => { shown = PAGE; renderList(); };
  for (const id of ["f-q", "f-region", "f-mine", "f-sort"]) $("#" + id).addEventListener("input", refresh);
  for (const c of document.querySelectorAll(".f-hide")) c.addEventListener("change", () => {
    store.set("hide", [...document.querySelectorAll(".f-hide:checked")].map((x) => x.value));
    refresh();
  });
  $("#more").addEventListener("click", () => { shown += PAGE; renderList(); });
  $("#job-list").addEventListener("click", (e) => {
    const b = e.target.closest("button.job");
    if (b) select(b.dataset.id);
  });
  $("#add-job").addEventListener("click", openAdd);
  $("#add-form").addEventListener("submit", saveAdd);
  $("#add-cancel").addEventListener("click", () => $("#add-dialog").close());
  $("#detail").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    const job = byId.get(String(selected));
    if (act === "add") return openAdd();
    if (act === "back") return select(null);
    if (!job || !act) return;
    const r = store.result(job.id);
    if (act === "score") doScore(job);
    else if (act === "cv") doCV(job);
    else if (act === "delete") deleteJob(job);
    else if (act === "cv-pdf") printPage(cvHTML(r.cv.cv), fileName(job, "CV"));
    else if (act === "letter-pdf") printPage(letterHTML(r.cv?.cv, $("#letter-text").value), fileName(job, "Motivation letter"));
    else if (act === "letter-copy") navigator.clipboard.writeText($("#letter-text").value).then(() => toast("Copied."));
  });
  $("#detail").addEventListener("submit", (e) => {
    e.preventDefault();
    const job = byId.get(String(selected));
    const q = new FormData(e.target).get("q").trim();
    if (!job || !q) return;
    if (e.target.dataset.act === "cv-revise") doReviseCV(job, q);
    else doReviseLetter(job, q);
  });
  $("#detail").addEventListener("input", debounce((e) => {
    if (e.target.id !== "letter-text") return;
    const r = store.result(selected);
    if (!r.letter) return;
    r.letter.letter = e.target.value;
    store.saveResult(selected, r);
  }, 400));
  window.addEventListener("resize", debounce(() => scalePreview($("#out-cv") || document.body), 150));
  window.jrlStarted = true; // js/boot.js shows a message if this never happens
  select(null);
  await loadJobs();
  renderList();
}

main();
