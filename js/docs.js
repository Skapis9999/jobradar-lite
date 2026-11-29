// Read an uploaded CV / letter (PDF, DOCX, TXT, MD, TEX) to plain text, in the browser.

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load " + src));
    document.head.appendChild(s);
  });
}

async function pdfText(file) {
  const pdfjs = await import("../vendor/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.mjs", import.meta.url).href;
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => (it.str || "") + (it.hasEOL ? "\n" : "")).join(""));
  }
  return pages.join("\n\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function docxText(file) {
  await loadScript("vendor/mammoth.browser.min.js");
  const r = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return r.value.replace(/\n{3,}/g, "\n\n").trim();
}

export async function readFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) return pdfText(file);
  if (name.endsWith(".docx")) return docxText(file);
  if (name.endsWith(".doc")) throw new Error("Old .doc files can't be read: save it as .docx or PDF first.");
  return (await file.text()).trim();
}
