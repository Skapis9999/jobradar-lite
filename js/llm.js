// Calls to Claude, straight from the visitor's browser with their own API key.
import Anthropic from "../vendor/anthropic.js";
import { getKey, settings } from "./store.js";

export const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5: best writing", price: [4, 20] },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5: about half the price", price: [2, 10] },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5: cheapest, weaker writing", price: [0.1, 0.5] },
];
const SEARCH_PRICE = 0.01; // $10 per 1000 web searches

function client() {
  const apiKey = getKey();
  if (!apiKey) throw new Error("Add your Anthropic API key in Settings first.");
  // The key belongs to the visitor and is sent only to api.anthropic.com.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

function friendly(e) {
  if (e instanceof Anthropic.AuthenticationError) return new Error("Your API key was rejected. Check it in Settings.");
  if (e instanceof Anthropic.PermissionDeniedError) return new Error("Your API key may not use this model: " + e.message);
  if (e instanceof Anthropic.RateLimitError) return new Error("Rate limit reached at Anthropic. Wait a minute and try again.");
  if (e instanceof Anthropic.APIConnectionError) return new Error("Could not reach api.anthropic.com. Check your connection.");
  if (e instanceof Anthropic.APIError) return new Error(e.error?.error?.message || e.message);
  return e;
}

export async function testKey() {
  try {
    await client().models.retrieve(settings().model);
  } catch (e) {
    throw friendly(e);
  }
}

function cost(model, usage) {
  const p = (MODELS.find((m) => m.id === model) || MODELS[0]).price;
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) * 1.25 +
    (usage.cache_read_input_tokens || 0) * 0.1;
  return (input * p[0] + (usage.output_tokens || 0) * p[1]) / 1e6 +
    (usage.server_tool_use?.web_search_requests || 0) * SEARCH_PRICE;
}

// One request (streamed, so long answers don't time out). Returns { text, cost, model }.
async function ask({ system, user, schema = null, effort = "high", tools = null, maxTokens = 32000 }) {
  const model = settings().model;
  const params = { model, max_tokens: maxTokens, system, output_config: { effort } };
  if (schema) params.output_config.format = { type: "json_schema", schema };
  if (tools) params.tools = tools;
  const betas = [];
  if (model !== "claude-haiku-5-5") { // if the model declines, the API retries on a fallback model
    betas.push("server-side-fallback-2026-07-01");
    params.fallbacks = "default";
  }
  const c = client();
  let messages = [{ role: "user", content: user }];
  let text = "", total = 0, served = model;
  try {
    for (let turn = 0; turn < 5; turn++) {
      const msg = await c.beta.messages.stream({ ...params, messages, betas }).finalMessage();
      total += cost(msg.model || model, msg.usage || {});
      served = msg.model || model;
      text += msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (msg.stop_reason === "pause_turn") { // a long web search: let the server continue
        messages = [...messages, { role: "assistant", content: msg.content }];
        continue;
      }
      if (msg.stop_reason === "refusal") throw new Error("The model declined this request.");
      if (msg.stop_reason === "max_tokens") throw new Error("The answer was too long and got cut off. Try again.");
      return { text, cost: total, model: served };
    }
    throw new Error("The model did not finish. Try again.");
  } catch (e) {
    throw friendly(e);
  }
}

const block = (tag, body) => `<${tag}>\n${(body || "").trim() || "(none given)"}\n</${tag}>`;

function candidate(d) {
  return [block("candidate_cv", d.cv), block("candidate_wishes", d.wishes),
    block("candidate_hard_preferences", d.rules)].join("\n\n");
}

function jobText(job) {
  return [`Company: ${job.company}`, `Title: ${job.title}`,
    `Location: ${[job.city, job.country].filter(Boolean).join(", ") || "unknown"}`,
    `Posted: ${job.posted || "unknown"}`, "", "Posting:", job.description].join("\n");
}

// ---------------------------------------------------------------- fit score

const S = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const str = { type: "string" };
const strs = { type: "array", items: str };

const SCORE_SCHEMA = S({
  fit_score: { type: "integer", description: "0-100" },
  seniority_fit: { type: "string", enum: ["good", "stretch", "too_senior", "too_junior"] },
  must_have_match: { ...strs, description: "posting requirements backed by the CV, max 6" },
  gaps: { ...strs, description: "posting requirements the candidate lacks, max 5" },
  red_flags: { ...strs, description: "e.g. unnamed client, unpaid, mandatory language the candidate lacks; may be empty" },
  why_fit: { ...str, description: "max 3 sentences: the strongest concrete link AND the main mismatch" },
  angle: { ...str, description: "cover-letter hook under 25 words: <specific candidate result> -> <specific need in the posting>" },
});

const SCORE_SYSTEM = `You are a strict, precise career advisor screening one job posting for ONE specific candidate.
Most postings are NOT a good fit; say so plainly.

Hard rules:
- The candidate's experience is EXACTLY what their CV shows. Never claim experience the CV does not show.
- must_have_match may only contain items that are both required by the posting and present in the CV.
- Score the ROLE (skills, domain, seniority) against the CV. Then apply the candidate's wishes when they state any
  (roles they want or don't want, locations, languages): a clash with a stated wish lowers the score.
- Seniority: compare the years and level the posting asks with the candidate's real experience.
  good = matches; stretch = asks somewhat more; too_senior = asks clearly more (e.g. 5+ years more, or a
  Lead/Principal/Manager title for a junior candidate); too_junior = internship, thesis or student role for an
  experienced candidate.
- A mandatory language the CV does not show is a red flag and caps the score at 40.

Score guide: 85-100 = matches the must-haves and the level; 65-84 = good with a few gaps; 40-64 = partial
match; below 40 = different field, far off in level, or a hard blocker.`;

export async function scoreFit(job, d) {
  const r = await ask({ system: SCORE_SYSTEM, user: candidate(d) + "\n\n" + block("job_posting", jobText(job)),
    schema: SCORE_SCHEMA, effort: "medium", maxTokens: 16000 });
  return { ...JSON.parse(r.text), cost: r.cost, model: r.model };
}

// ---------------------------------------------------------------- CV

const CV_SCHEMA = S({
  name: str,
  headline: { ...str, description: "short professional title for this job, e.g. 'Machine Learning Engineer'" },
  contact: { ...strs, description: "items from the CV header: city, email, phone, LinkedIn / GitHub / website URLs" },
  summary: { ...str, description: "about 2 lines aimed at this job's daily work; may be empty" },
  sections: {
    type: "array",
    items: S({
      title: str,
      kind: { type: "string", enum: ["entries", "skills", "text"] },
      entries: {
        type: "array",
        description: "for kind=entries (experience, education, projects); else empty",
        items: S({ title: str, org: str, location: str, dates: str, bullets: strs }),
      },
      rows: { type: "array", description: "for kind=skills; else empty", items: S({ label: str, items: str }) },
      text: { ...str, description: "for kind=text; else empty" },
    }),
  },
  notes: S({
    archetype: { ...str, description: "the kind of role this CV is aimed at" },
    requirement_evidence: { type: "array", items: S({ requirement: str, evidence: str }) },
    titles_changed: { type: "array", items: S({ original: str, used: str }) },
    dropped: { ...strs, description: "CV items left out and why" },
    gaps: { ...strs, description: "posting requirements the CV cannot support" },
    open_questions: { ...strs, description: "things to ask the candidate that would strengthen this CV" },
  }),
});

const CV_SYSTEM = `You are an expert CV writer. You turn the candidate's full CV into a tailored ONE-PAGE CV for one job.
You act independently: adapt job titles, section order, bullet count and length, which projects appear, and how
the skills look, whatever makes THIS CV strongest for THIS job. Only the honesty rules and the candidate's hard
preferences are fixed.

1. Honesty rules (never break these)
- The candidate's CV is the only source of facts. Every claim, number, date, employer, degree and tool must come
  from it. Wording and framing may change; facts may not.
- Confident, not false: pick the strongest true framing, lead with the best number, use strong verbs. Never
  invent or inflate numbers, and never merge two facts into a bigger one.
- A requirement the CV can't support is a gap: leave it out of the CV and list it in notes.gaps. Never add a
  skill because the job asks for it.
- Follow the candidate's hard preferences and wishes (e.g. no GPA, spelling variant, things to always include).

2. Job titles
- You may retitle a role to describe the work better for this job, but keep the same seniority (an internship
  stays "Intern"; never "Senior" or "Lead" for a role that wasn't) and stay truthful to the work in the bullets.
  Company, dates and location never change. Record every changed title in notes.titles_changed.

3. Content and layout (the CV must fit exactly one A4 page at about 10pt)
- Default order: Summary, then Experience and Education (whichever is stronger for this job first), Projects,
  Skills. Change it when it tells a better story. Entries within a section stay reverse-chronological; reorder
  bullets by relevance, never the roles themselves.
- Summary: about 2 lines, aimed at what this job does every day. One "I" sentence at most; no first person in
  bullets.
- Bullets: strong verb (past tense; present for a current role) + what + measurable result. 1-2 lines each.
  Most relevant bullet first. Mirror the posting's vocabulary where it is true.
- Bold 1-3 key phrases per bullet that match the posting's keywords by wrapping them in **double asterisks**;
  never whole sentences. No other markup.
- Skills: rows such as "Programming", "ML / Vision", "Tools"; the job's tools first; drop what the job doesn't
  care about. Each row fits on one line.
- No filler words ("passionate", "hard-working", "various", "leveraged", "dynamic").
- Typical one-page budget: summary + 3-4 sections, 12-18 bullets in total. The page is measured after you
  answer; you may be asked to shorten or lengthen it.
- The ad's top 3 requirements should be visible in the top half of the page.
- Write in the language of the posting unless the candidate's wishes say otherwise.

4. Notes (for the candidate, not on the CV): archetype, requirement -> evidence map, titles changed, dropped
items, gaps, open questions.`;

export async function writeCV(job, d) {
  const user = candidate(d) + "\n\n" + block("job_posting", jobText(job)) +
    "\n\nWrite the tailored one-page CV for this job.";
  const r = await ask({ system: CV_SYSTEM, user, schema: CV_SCHEMA, effort: "high" });
  return { cv: JSON.parse(r.text), cost: r.cost, model: r.model };
}

export async function reviseCV(job, d, cv, instruction) {
  const user = candidate(d) + "\n\n" + block("job_posting", jobText(job)) + "\n\n" +
    block("current_tailored_cv_json", JSON.stringify(cv, null, 1)) + "\n\n" + block("change_requested", instruction) +
    "\n\nReturn the full revised CV. Change only what the request needs; keep everything else as it is.";
  const r = await ask({ system: CV_SYSTEM, user, schema: CV_SCHEMA, effort: "high" });
  return { cv: JSON.parse(r.text), cost: r.cost, model: r.model };
}

// ---------------------------------------------------------------- motivation letter

const LETTER_SYSTEM = (short, research) => `You are an experienced career coach writing a motivation letter on the
candidate's behalf, in their voice (first person).

Sources of facts about the candidate: their CV and their earlier letters (for background stories and their way of
writing), nothing else. If they disagree, the CV wins. The candidate's hard preferences apply.

Focus
- The heart of the letter is WHY the candidate wants to work at this company, in this role. Most of the letter is
  about that; experience appears only as evidence for the motivation, never as a CV summary.
- Pick one or two achievements that best fit the role and connect them to what the company actually does.
- The motivation must be specific to this company: its product, technology, customers, mission or recent work.
  A paragraph that would work for any other company is too generic.
- Present the candidate with the professional identity that fits the role best, using only real experience.
- Stay consistent with the tailored CV (same titles and framing).

Honesty
- Never invent experience, results, numbers or skills.
- Never invent facts about the company. ${research
    ? "Use the web search tool (a few searches at most) to learn what the company builds, for whom, its technology, mission and recent news. Use only facts you found or that the posting states."
    : "Use only what the posting says about the company."} If you can't confirm something, leave it out.

Style
- ${short
    ? "This is a SHORT motivation for an application form's \"Why do you want to work here?\" field: 120-200 words, no salutation, no sign-off, no letter format."
    : "About three-quarters of a page: 300-350 words, never more than one page. Starts with a salutation (\"Dear Hiring Manager,\" or \"Dear <Name>,\" when the posting names a contact), then the paragraphs, then \"Kind regards,\" and the candidate's name. No address block, date or subject line."}
- Flowing paragraphs: no lists, no headings, no links, no citations or source names.
- Professional, confident and specific. Avoid cliches: "I am writing to express my interest", "I am thrilled",
  "perfect fit", "fast-paced environment", "passionate", "dynamic team", "leverage".
- Write in the language of the posting unless the candidate's wishes say otherwise.
- If the candidate's earlier letters show a recognisable voice, match it.

Answer format (exactly):
<letter>
the letter text only
</letter>
<notes>
identity used; achievements chosen; company facts relied on, each with its source; anything important the
posting requires that the candidate's documents don't cover
</notes>`;

export async function writeLetter(job, d, cv, { short = false, instruction = "", previous = "" } = {}) {
  const research = settings().research;
  let user = candidate(d) + "\n\n" + block("candidate_earlier_letters", d.letters) + "\n\n" +
    block("job_posting", jobText(job)) + "\n\n" +
    block("tailored_cv_json", cv ? JSON.stringify({ name: cv.name, headline: cv.headline, summary: cv.summary,
      titles_changed: cv.notes?.titles_changed }) : "");
  if (previous && instruction) {
    user += "\n\n" + block("current_letter", previous) + "\n\n" + block("change_requested", instruction) +
      "\n\nRewrite the letter with this change; keep what the request doesn't touch.";
  } else {
    user += `\n\nWrite the ${short ? "short motivation" : "motivation letter"} for this job.`;
  }
  const tools = research ? [{ type: "web_search_20260209", name: "web_search", max_uses: 4 }] : null;
  const r = await ask({ system: LETTER_SYSTEM(short, research), user, effort: "high", tools });
  const letter = (r.text.match(/<letter>([\s\S]*?)<\/letter>/) || [])[1];
  const notes = (r.text.match(/<notes>([\s\S]*?)<\/notes>/) || [])[1];
  if (!letter) throw new Error("The model's answer had no letter in it. Try again.");
  return { letter: letter.trim(), notes: (notes || "").trim(), short, cost: r.cost, model: r.model };
}

// Checks a script can do (the judgement items are the model's).
const CLICHES = ["i am writing to express", "i am thrilled", "perfect fit", "fast-paced", "passionate", "dynamic team",
  "leverage", "i am excited to apply", "great fit", "team player", "go-getter", "synergy"];

export function letterWarnings(text, short) {
  const words = (text.match(/\S+/g) || []).length;
  const out = [];
  const [lo, hi] = short ? [120, 200] : [300, 350];
  if (words < lo - 20 || words > hi + 20) out.push(`${words} words (aim for ${lo}-${hi})`);
  for (const c of CLICHES) if (text.toLowerCase().includes(c)) out.push(`cliche: "${c}"`);
  if (/^\s*([-*•]|\d+\.)\s/m.test(text)) out.push("contains a list");
  if (/https?:\/\/|www\./i.test(text)) out.push("contains a link");
  return { words, warnings: out };
}
