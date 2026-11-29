"""Export JobRadar's open AI / ML jobs to static files for the site.

Run with JobRadar's Python, from anywhere:

    python tools/export_jobs.py --jobradar ../JobRadar

Writes data/jobs.json (the list) and data/desc/<id>.md (one ad text per job, loaded when a visitor opens it).
Only public ad data is exported: no scores, tags, notes, applications or profile. The database is opened
read-only.

Kept: open (not expired) jobs whose title passes JobRadar's topic filter and whose text has enough AI / ML terms.
Dropped: duplicates, ads closed at the company, ads without text or in an unreadable language, PLC roles and
refugee-only programmes. JobRadar's personal filters (senior, junior, PhD, student, internship, skipped
companies) are NOT applied: those jobs are kept and labelled so visitors can filter themselves.
"""
import argparse
import json
import re
import sqlite3
import sys
from datetime import date
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
DROP = {"duplicate", "title_not_relevant", "no_description", "other_language", "closed_at_company",
        "refugee_only", "plc"}
# Academic jobs (hidden by default on the site): an academic title, or a research role at a university / UMC.
ACADEMIC_TITLE = re.compile(
    r"\b(ph\.?\s?d|doctoral|doctorate|postdoc\w*|post-doc\w*|promovendus|professor\w*|lecturer|docent|hoogleraar|"
    r"tenure[- ]track|faculty|universitair|wetenschappelijk|research (assistant|associate|fellow))", re.I)
ACADEMIC_EMPLOYER = re.compile(r"universit|universiteit|hogeschool|\bumc\b|medical cent|medisch centrum", re.I)
RESEARCH_ROLE = re.compile(r"research|onderzoe|scientist|wetenschap", re.I)
MIN_SIGNAL = 3  # ML + GenAI terms needed to count as an AI / ML job (JobRadar uses 2, but has its LLM as a second filter)


def academic(title: str, company: str) -> bool:
    return bool(ACADEMIC_TITLE.search(title) or (ACADEMIC_EMPLOYER.search(company or "") and RESEARCH_ROLE.search(title)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobradar", default=str(SITE.parent / "JobRadar"), help="JobRadar folder")
    ap.add_argument("--out", default=str(SITE / "data"))
    args = ap.parse_args()
    root = Path(args.jobradar).resolve()
    sys.path.insert(0, str(root))
    from jobradar import facts  # noqa: E402  (needs JobRadar's environment)

    con = sqlite3.connect(f"file:{root / 'data' / 'jobradar.sqlite'}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    code = facts._analysis_code()
    stored = {r[0]: dict(lang=r[1], dutch_required=r[2], years_required=r[3], ml_signal=r[4], genai_signal=r[5])
              for r in con.execute("SELECT key, lang, dutch_required, years_required, ml_signal, genai_signal "
                                   "FROM text_analysis WHERE code = ?", (code,))}
    rows = con.execute(
        """SELECT j.id, j.url, j.title, j.description_md, j.posted_at, j.first_seen, c.name AS company,
                  f.region, f.country, f.city, f.lang, f.dutch_required, f.years_required, f.ml_signal,
                  f.genai_signal, f.excluded_reason, f.duplicate_of
           FROM jobs j JOIN companies c ON c.id = j.company_id JOIN facts f ON f.job_id = j.id
           WHERE j.expired_at IS NULL""").fetchall()

    picked = []
    for r in rows:
        reason, title, desc = r["excluded_reason"], r["title"] or "", r["description_md"] or ""
        if reason in DROP or r["duplicate_of"] or not desc.strip() or not r["url"]:
            continue
        if reason is None:
            a = dict(lang=r["lang"], dutch_required=r["dutch_required"], years_required=r["years_required"],
                     ml_signal=r["ml_signal"], genai_signal=r["genai_signal"])
        else:  # excluded by a personal filter: JobRadar did not analyse the text, so do it here
            if not facts.title_is_candidate(title):
                continue
            a = stored.get(facts.text_key(title, desc)) or facts.analyse_text(title, desc)
            if a["lang"] not in facts.READABLE_LANGS:
                continue
        if (a["ml_signal"] or 0) + (a["genai_signal"] or 0) < MIN_SIGNAL:
            continue
        picked.append((r, a))

    # Jobs JobRadar dropped for a personal reason were never de-duplicated: keep one per company + title.
    seen, jobs = set(), []
    picked.sort(key=lambda p: (p[0]["excluded_reason"] is not None, -len(p[0]["description_md"])))
    for r, a in picked:
        key = (facts.company_key(r["company"]), facts.norm_title(r["title"]))
        if key in seen:
            continue
        seen.add(key)
        jobs.append((r, a))

    out = Path(args.out)
    desc_dir = out / "desc"
    desc_dir.mkdir(parents=True, exist_ok=True)
    fields = ["id", "title", "company", "city", "country", "region", "url", "posted", "lang", "dutch", "years",
              "level", "academic"]
    index, keep = [], set()
    for r, a in sorted(jobs, key=lambda p: p[0]["posted_at"] or p[0]["first_seen"] or "", reverse=True):
        title = r["title"]
        level = ("phd" if facts.PHD.search(title) else "intern" if facts.INTERNSHIP.search(title)
                 else "student" if facts.STUDENT_ONLY.search(title)
                 else "graduate" if facts.EARLY_CAREER.search(title) else "junior" if facts.JUNIOR.search(title)
                 else "senior" if facts.SENIOR_TITLE.search(title) or (a["years_required"] or 0) >= 5 else "")
        index.append([r["id"], title, r["company"], r["city"] or "", r["country"] or "", r["region"] or "unknown",
                      r["url"], (r["posted_at"] or r["first_seen"] or "")[:10], a["lang"] or "",
                      1 if a["dutch_required"] else 0, a["years_required"], level, 1 if academic(title, r["company"]) else 0])
        name = f"{r['id']}.md"
        keep.add(name)
        p = desc_dir / name
        text = r["description_md"]
        if not p.exists() or p.read_text(encoding="utf-8") != text:
            p.write_text(text, encoding="utf-8", newline="\n")
    removed = 0
    for p in desc_dir.glob("*.md"):
        if p.name not in keep:
            p.unlink()
            removed += 1
    (out / "jobs.json").write_text(json.dumps({"generated": date.today().isoformat(), "fields": fields,
                                               "jobs": index}, ensure_ascii=False, separators=(",", ":")),
                                   encoding="utf-8", newline="\n")
    regions = {}
    for j in index:
        regions[j[5]] = regions.get(j[5], 0) + 1
    print(f"{len(index)} jobs exported ({regions}), {removed} old descriptions removed -> {out}")


if __name__ == "__main__":
    main()
