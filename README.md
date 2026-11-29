# JobRadar Lite

**Live:** https://skapis9999.github.io/jobradar-lite/

A browser-only companion to [JobRadar](https://skapis9999.github.io/projects/jobradar.html). Browse AI / ML job
openings (or paste your own ad), and let Claude, with **your own API key**, score the fit and write a tailored
one-page CV and a motivation letter from **your** documents.

- **No server.** A static GitHub Pages site. Your API key, CV, letters, added jobs and results stay in your browser
  (localStorage; the key only for the tab unless you tick "remember"). They are sent only to `api.anthropic.com`,
  and only when you press a button. A Content-Security-Policy allows no other network destination.
- **Honest CVs.** The prompts (ported from JobRadar's CV pipeline) allow only facts from your CV and list gaps
  instead of filling them.
- **One page.** The CV is rendered as an A4 page and measured; if it overflows or is mostly empty, Claude is asked
  to shorten or fill it (up to 2 rounds). Save it as a PDF with the browser's print dialog.
- **No job scanning.** The job list is a periodic export from JobRadar (`data/`).

## Updating the job list (maintainer)

With JobRadar's Python environment:

```
python tools/export_jobs.py --jobradar ../JobRadar
git add data && git commit -m "Update jobs" && git push
```

The export takes only public ad data (title, company, location, link, ad text, and labels for level / Dutch
required) for open AI / ML jobs, and no scores, tags, notes or profile data.

## Libraries

Copied into `vendor/` so the page loads no third-party scripts: `npm install && npm run vendor`
(Anthropic TypeScript SDK, pdf.js, mammoth, marked, DOMPurify).
