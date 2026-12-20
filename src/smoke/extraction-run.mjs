// SMOKE ONLY (T-01). Local driver for the smoke web trigger. Not imported by the app.
// Usage: SMOKE_URL=... SMOKE_KEY=... node src/smoke/extraction-run.mjs <model> <tag> <id|all> [more ids]
//        node src/smoke/extraction-run.mjs --table <tag> [tag...]
// Texts are read locally and sent in the request; raw records land in fixtures/requirements/external/runs/.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";

const DIR = "fixtures/requirements/external";
const RUNS = `${DIR}/runs`;
const PRICE = { "claude-sonnet-5-5": [2, 10], "claude-haiku-5-5": [0.5, 2.5] }; // $ per 1M tokens in/out, forge-llms-api-pricing
const SHORT = { sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" };
mkdirSync(RUNS, { recursive: true });

export function texts() {
  const out = {};
  for (const f of readdirSync(DIR).filter((f) => /^[su]\d\d-.*\.md$/.test(f))) {
    out[f.slice(0, 3)] = readFileSync(`${DIR}/${f}`, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  }
  out.refund =
    "Customers can request a refund within 30 days of purchase. Premium customers receive an additional 15 days. Discounted purchases are excluded.";
  return out;
}

async function call(body) {
  const r = await fetch(process.env.SMOKE_URL, {
    method: "POST",
    headers: { "content-type": "application/json", "x-smoke-key": process.env.SMOKE_KEY },
    body: JSON.stringify(body),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t}`);
  return JSON.parse(t);
}

const cost = (rec) =>
  rec.attempts.reduce((s, a) => {
    const [pi, po] = PRICE[rec.model];
    return s + ((a.usage?.input_tokens ?? 0) * pi + (a.usage?.output_tokens ?? 0) * po) / 1e6;
  }, 0);

function row(id, rec) {
  const a = rec.attempts ?? [];
  const valid = !rec.valid ? (rec.error ? "error" : "no / no") : a.length === 1 ? "yes" : "no / yes";
  const secs = a.reduce((s, x) => s + x.ms, 0) / 1000;
  const tin = a.reduce((s, x) => s + (x.usage?.input_tokens ?? 0), 0);
  const tout = a.reduce((s, x) => s + (x.usage?.output_tokens ?? 0), 0);
  const interps = rec.supported === false ? "unsupported" : rec.interpretations ?? "-";
  const sep = rec.supported ? `${rec.separatedPairs}/${rec.pairs}` : "-";
  return { id, model: rec.model, valid, interps, sep, secs, tin, tout, cost: cost(rec) };
}

async function run(model, tag, ids) {
  const all = texts();
  for (const id of ids) {
    const runId = `${tag}-${id}`;
    if (existsSync(`${RUNS}/${runId}.json`)) { console.log(`skip ${runId} (saved)`); continue; }
    await call({ op: "run", runId, model, text: all[id] });
    console.log(`queued ${runId}`);
  }
  const pending = new Set(ids.map((id) => `${tag}-${id}`).filter((r) => !existsSync(`${RUNS}/${r}.json`)));
  const t0 = Date.now();
  while (pending.size && Date.now() - t0 < 20 * 60e3) {
    await new Promise((r) => setTimeout(r, 10e3));
    for (const runId of [...pending]) {
      const rec = await call({ op: "get", runId });
      if (rec?.status !== "done") continue;
      writeFileSync(`${RUNS}/${runId}.json`, JSON.stringify(rec, null, 2));
      pending.delete(runId);
      const r = row(runId, rec);
      console.log(`done ${runId}: valid=${r.valid} interps=${r.interps} sep=${r.sep} ${r.secs}s in=${r.tin} out=${r.tout} $${r.cost.toFixed(4)}`);
      if (rec.error) console.log(JSON.stringify(rec.attempts.at(-1).error));
    }
  }
  if (pending.size) console.log(`still pending: ${[...pending].join(" ")}`);
}

function table(tags) {
  for (const tag of tags) {
    const files = readdirSync(RUNS).filter((f) => f.startsWith(`${tag}-`)).sort();
    const rows = files.map((f) => row(f.slice(tag.length + 1, -5), JSON.parse(readFileSync(`${RUNS}/${f}`, "utf8"))));
    console.log(`\n### ${tag}`);
    console.log("| Text | Model | Valid (first / after retry) | Interpretations | Separated pairs | Seconds | Tokens in/out | Cost |");
    console.log("|---|---|---|---|---|---|---|---|");
    for (const r of rows) console.log(`| ${r.id} | ${r.model} | ${r.valid} | ${r.interps} | ${r.sep} | ${r.secs.toFixed(1)} | ${r.tin}/${r.tout} | $${r.cost.toFixed(4)} |`);
    const sup = rows.filter((r) => r.id.startsWith("s"));
    const pass = sup.filter((r) => r.valid !== "error" && !r.valid.endsWith("no") && /^[1-9]/.test(r.sep)).length;
    const uns = rows.filter((r) => r.id.startsWith("u") && r.interps === "unsupported").length;
    const secs = rows.map((r) => r.secs).sort((a, b) => a - b);
    const total = rows.reduce((s, r) => s + r.cost, 0);
    console.log(`bar: ${pass}/${sup.length} supported pass; ${uns}/${rows.filter((r) => r.id.startsWith("u")).length} unsupported flagged; ` +
      `p50 ${secs[Math.floor((secs.length - 1) / 2)]?.toFixed(1)}s max ${secs.at(-1)?.toFixed(1)}s; mean $${(total / rows.length).toFixed(4)}/analysis; total $${total.toFixed(4)}`);
  }
}

const [a, b, ...rest] = process.argv.slice(2);
if (a === "--table") table([b, ...rest]);
else {
  const model = SHORT[a] ?? a;
  const ids = rest[0] === "all" ? Object.keys(texts()).filter((k) => k !== "refund").sort() : rest;
  await run(model, b, ids);
}
