// Render the tailored CV (and the letter) as an A4 page, measure whether it fits, and print it to PDF.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// **bold** only; everything else is escaped.
const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\*\*/g, "");

function contactItem(c) {
  const t = String(c).trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return `<a href="mailto:${esc(t)}">${esc(t)}</a>`;
  if (/^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(t) && /[./]/.test(t) && !/\s/.test(t)) {
    const href = /^https?:\/\//i.test(t) ? t : "https://" + t;
    return `<a href="${esc(href)}">${esc(t.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""))}</a>`;
  }
  return esc(t);
}

function header(cv) {
  return `<header class="cv-head">
    <h1>${esc(cv.name)}</h1>
    ${cv.headline ? `<div class="cv-headline">${esc(cv.headline)}</div>` : ""}
    <div class="cv-contact">${(cv.contact || []).filter(Boolean).map(contactItem).join('<span class="sep">·</span>')}</div>
  </header>`;
}

function section(s) {
  let body = "";
  if (s.kind === "skills") {
    body = `<table class="cv-skills">${(s.rows || []).map((r) =>
      `<tr><th>${esc(r.label)}</th><td>${rich(r.items)}</td></tr>`).join("")}</table>`;
  } else if (s.kind === "text") {
    body = `<p>${rich(s.text)}</p>`;
  } else {
    body = (s.entries || []).map((e) => `<div class="cv-entry">
      <div class="cv-row"><span class="cv-title">${esc(e.title)}</span><span class="cv-dates">${esc(e.dates)}</span></div>
      ${e.org || e.location ? `<div class="cv-row cv-org"><span>${esc(e.org)}</span><span>${esc(e.location)}</span></div>` : ""}
      ${(e.bullets || []).length ? `<ul>${e.bullets.map((b) => `<li>${rich(b)}</li>`).join("")}</ul>` : ""}
    </div>`).join("");
  }
  return `<section><h2>${esc(s.title)}</h2>${body}</section>`;
}

export function cvHTML(cv) {
  return `<div class="page cv-page"><div class="page-content">
    ${header(cv)}
    ${cv.summary ? `<p class="cv-summary">${rich(cv.summary)}</p>` : ""}
    ${(cv.sections || []).map(section).join("")}
  </div></div>`;
}

export function letterHTML(cv, letter) {
  const paras = letter.split(/\n\s*\n/).map((p) => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
  return `<div class="page letter-page"><div class="page-content">
    ${cv ? header(cv) : ""}<div class="letter-body">${paras}</div>
  </div></div>`;
}

// How full the page is: 1.0 = exactly full, > 1 = overflows. Needs the page to be in the document.
export function measure(pageEl) {
  const content = pageEl.querySelector(".page-content");
  const cs = getComputedStyle(pageEl);
  const avail = pageEl.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const used = content.scrollHeight;
  const lineHeight = parseFloat(getComputedStyle(pageEl.querySelector("li, p") || content).lineHeight) || 16;
  return { ratio: used / avail, lines: Math.round((used - avail) / lineHeight) };
}

// Print one page as its own PDF (the browser's "Save as PDF").
export function printPage(html, title) {
  const root = document.createElement("div");
  root.id = "print-root";
  root.innerHTML = html;
  document.body.appendChild(root);
  document.body.classList.add("printing");
  const oldTitle = document.title;
  document.title = title; // becomes the default file name
  const done = () => {
    root.remove();
    document.body.classList.remove("printing");
    document.title = oldTitle;
    window.removeEventListener("afterprint", done);
  };
  window.addEventListener("afterprint", done);
  window.print();
}
