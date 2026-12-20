// Gathers the text Fork analyzes: the issue (summary + description) and up to five linked issues.
// Runs in the resolver, as the invoking user, so a linked issue the user cannot see is never read (Jira answers 404).
// The fetch is injected (forge.ts passes asUser().requestJira) so this file loads in tests without @forge/*.
// Get issue: https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-get
// ADF: https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
import { createHash } from "node:crypto";
import type { SourceText } from "../core/index";

export const MAX_LINKED = 5;
/** Characters of source text sent to the model. T-01 ran at this cap; it keeps cost and latency bounded and the queue payload far under 200 KB. */
export const MAX_CHARS = 12000;

/** GET /rest/api/3/issue/{key}?fields=... as the user. `body` is the parsed JSON on 200. */
export type FetchIssue = (key: string, fields: string) => Promise<{ status: number; body?: unknown }>;

type Node = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: Node[] };

/** Atlassian Document Format to plain text: one line per block, list items prefixed, table cells joined with " | ". */
export function adfToText(doc: unknown): string {
  if (typeof doc === "string") return doc; // API v2 style or a plain string
  return render(doc as Node).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function render(n: Node | undefined): string {
  if (!n || typeof n !== "object") return "";
  const kids = (sep: string) => (n.content ?? []).map((c) => render(c)).join(sep);
  const a = n.attrs ?? {};
  switch (n.type) {
    case "text": return n.text ?? "";
    case "hardBreak": return "\n";
    case "mention": return String(a.text ?? "");
    case "emoji": return String(a.text ?? a.shortName ?? "");
    case "status": return String(a.text ?? "");
    case "inlineCard": return String(a.url ?? "");
    case "date": return dateText(a.timestamp);
    case "rule": return "\n---\n";
    case "media": case "mediaSingle": case "mediaGroup": case "mediaInline": return "";
    case "paragraph": case "heading": case "codeBlock": return `${kids("")}\n`;
    case "bulletList": case "orderedList": {
      const start = typeof a.order === "number" ? a.order : 1;
      return (n.content ?? [])
        .map((item, i) => `${n.type === "orderedList" ? `${start + i}.` : "-"} ${renderItem(item)}`)
        .join("") + "\n";
    }
    case "table": return `${kids("")}\n`;
    case "tableRow": return (n.content ?? []).map((c) => render(c).trim().replace(/\n+/g, " ")).join(" | ") + "\n";
    default: return kids(""); // doc, blockquote, panel, expand, listItem, tableCell and anything new: just the children
  }
}

/** A list item's blocks on one line each, nested lists indented. */
function renderItem(item: Node): string {
  const text = render(item).replace(/\n+$/, "");
  return text.replace(/\n/g, "\n  ") + "\n";
}

function dateText(ts: unknown): string {
  const n = Number(ts);
  if (!Number.isFinite(n)) return "";
  return new Date(n < 1e11 ? n * 1000 : n).toISOString().slice(0, 10); // the doc example is in seconds; Jira writes ms
}

/** The issue's own source text. Shared with samples.ts so a sample issue hashes to its bundled sample by construction. */
export function issueText(summary: string, description: string): string {
  return description.trim() ? `${summary.trim()}\n\n${description.trim()}` : summary.trim();
}

/** SHA-256 of the normalised sources: whitespace collapsed, kind and key included, in order. */
export function hashSources(sources: SourceText[]): string {
  const norm = sources
    .map((s) => `${s.kind}:${s.kind === "linked-issue" ? s.key : ""}\n${s.text.replace(/\s+/g, " ").trim()}`)
    .join("\n\n");
  return createHash("sha256").update(norm).digest("hex");
}

export type Gathered = {
  sources: SourceText[];
  hash: string;
  warnings: string[];
  /** True when the description is empty and no linked issue has text: nothing for the model to read. */
  empty: boolean;
};

type IssueBody = {
  key?: string;
  fields?: {
    summary?: string;
    description?: unknown;
    issuelinks?: { inwardIssue?: { key?: string }; outwardIssue?: { key?: string } }[];
  };
};

export class SourceError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** Reads the issue and its linked issues with the caller's permissions, converts to text, truncates, hashes. */
export async function gatherSources(fetchIssue: FetchIssue, issueKey: string): Promise<Gathered> {
  const res = await fetchIssue(issueKey, "summary,description,issuelinks");
  if (res.status !== 200) throw new SourceError(`Fork could not read ${issueKey}. Check that you can open it, then try again.`, res.status);
  const issue = res.body as IssueBody;
  const f = issue.fields ?? {};
  const description = f.description ? adfToText(f.description) : "";
  const warnings: string[] = [];

  const keys = [...new Set((f.issuelinks ?? []).map((l) => l.inwardIssue?.key ?? l.outwardIssue?.key).filter((k): k is string => !!k && k !== issueKey))];
  if (keys.length > MAX_LINKED) warnings.push(`Only the first ${MAX_LINKED} of ${keys.length} linked issues were read.`);
  const linked = await Promise.all(
    keys.slice(0, MAX_LINKED).map(async (key): Promise<SourceText | null> => {
      try {
        const r = await fetchIssue(key, "summary,description");
        if (r.status !== 200) return null; // 404/403: the user cannot see it, so it is not read
        const lf = (r.body as IssueBody).fields ?? {};
        const text = issueText(lf.summary ?? "", lf.description ? adfToText(lf.description) : "");
        return text ? { kind: "linked-issue", key, text } : null;
      } catch {
        return null;
      }
    }),
  );

  const sources = truncate(
    [{ kind: "issue", text: issueText(f.summary ?? "", description) }, ...linked.filter((s): s is SourceText => s !== null)],
    warnings,
  );
  return { sources, hash: hashSources(sources), warnings, empty: !description.trim() && sources.length === 1 };
}

/** Keeps the total under MAX_CHARS. Linked issues go first (last one first); the issue's own text is cut only if it alone is too long. */
export function truncate(sources: SourceText[], warnings: string[]): SourceText[] {
  const [issue, ...linked] = sources;
  if (issue.text.length > MAX_CHARS) {
    warnings.push(`The issue text is longer than ${MAX_CHARS} characters; only the first ${MAX_CHARS} were analyzed${linked.length ? ", and linked issues were left out" : ""}.`);
    return [{ ...issue, text: issue.text.slice(0, MAX_CHARS) }];
  }
  let left = MAX_CHARS - issue.text.length;
  const kept: SourceText[] = [];
  let cut = false;
  for (const s of linked) {
    if (left <= 0) { cut = true; continue; }
    if (s.text.length > left) { kept.push({ ...s, text: s.text.slice(0, left) }); cut = true; left = 0; continue; }
    kept.push(s);
    left -= s.text.length;
  }
  if (cut) warnings.push(`The text was longer than ${MAX_CHARS} characters, so linked issues were shortened or left out.`);
  return [issue, ...kept];
}
