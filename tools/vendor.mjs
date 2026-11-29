// Copies / bundles the browser libraries into vendor/ (run: npm install && npm run vendor).
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("vendor", { recursive: true });
const bundle = (name, contents) => build({
  stdin: { contents, resolveDir: ".", loader: "js" }, bundle: true, format: "esm", platform: "browser",
  target: "es2022", minify: true, legalComments: "eof", outfile: `vendor/${name}.js`,
});
await bundle("anthropic", 'export { default } from "@anthropic-ai/sdk";');
await bundle("marked", 'export { marked } from "marked";');
await bundle("purify", 'export { default } from "dompurify";');
copyFileSync("node_modules/mammoth/mammoth.browser.min.js", "vendor/mammoth.browser.min.js");
copyFileSync("node_modules/pdfjs-dist/build/pdf.min.mjs", "vendor/pdf.min.mjs");
copyFileSync("node_modules/pdfjs-dist/build/pdf.worker.min.mjs", "vendor/pdf.worker.min.mjs");
console.log("vendor/ updated");
