// The panel's resolver calls (DESIGN.md §7): getState, analyze, createSample (T-20); startSession, claimSeat,
// releaseSeat, submitVotes, reveal (T-21); resolve, approveContract, exportGherkin (T-22).
// Identity and issue always come from the resolver context, never the payload:
//   https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/
//   jira:issuePanel context (issue.key, project.id): https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-issue-panel/
// Every call is wrapped: a Refusal becomes { error: code, message }; anything else a generic message. Nothing throws to the panel.
import type Resolver from "@forge/resolver";
import type { Request } from "@forge/resolver";
import api, { route } from "@forge/api";
import { enqueueAnalysis } from "../extract/forge";
import { SAMPLES, descriptionAdf } from "../extract/samples";
import { forgeKv } from "../store/forge-kv";
import { Refusal, approveContract, claimSeat, releaseSeat, resolve, reveal } from "../store/session";
import {
  BadRequest, buildState, exportGherkin, maskLinked, parseAnswers, parseMode, parseResolve, parseSeat, pickIssueType, startSession, submitAndAdvance,
} from "./state";
import type { Failure, PanelState } from "./state";
import { registerReplay } from "./replay"; // T-24

export type AnalyzeResult = { status: string } | Failure;
export type CreateSampleResult = { issueKey: string } | Failure;
export type GetStateResult = PanelState | Failure;
export type ExportGherkinResult = { text: string } | Failure;

type Ctx = { accountId: string; issueKey: string; projectId: string };

/** A refusal raised inside this file; same shape as the store's Refusal when it reaches the panel. */
class Refused extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function ctx(req: Request): Ctx {
  const c = req.context as { accountId?: string; extension?: { issue?: { key?: string }; project?: { id?: string | number } } };
  const issueKey = c.extension?.issue?.key;
  const projectId = c.extension?.project?.id;
  if (!c.accountId) throw new Refused("no-account", "Sign in to Jira to use Fork.");
  if (!issueKey || projectId === undefined) throw new Refused("no-issue", "Fork runs in an issue's panel; open an issue and try again.");
  return { accountId: c.accountId, issueKey, projectId: String(projectId) };
}

function guard<T>(name: string, fn: (req: Request) => Promise<T>) {
  return async (req: Request): Promise<T | Failure> => {
    try {
      return await fn(req);
    } catch (err) {
      if (err instanceof Refusal || err instanceof Refused || err instanceof BadRequest) return { error: err.code, message: err.message };
      console.log(`fork: ${name} failed: ${(err as Error)?.stack ?? String(err)}`);
      return { error: "internal", message: "Something went wrong in Fork. Reload the page and try again." };
    }
  };
}

// What the panel gets: the stored state, minus quotes from linked issues this user cannot open (read as the user).
async function stateFor(c: Ctx) {
  return maskLinked(await buildState(forgeKv, c.issueKey, c.accountId), async (key) =>
    (await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary`, { headers: { Accept: "application/json" } })).ok,
  );
}

export function registerFork(resolver: Resolver): Resolver {
  resolver.define(
    "getState",
    guard("getState", async (req) => {
      const c = ctx(req);
      return stateFor(c);
    }),
  );

  resolver.define(
    "analyze",
    guard("analyze", async (req) => {
      const c = ctx(req);
      const job = await enqueueAnalysis(c.issueKey, c.accountId);
      return { status: job.status };
    }),
  );

  resolver.define(
    "createSample",
    guard("createSample", async (req) => {
      const c = ctx(req);
      const id = (req.payload as { sampleId?: unknown } | undefined)?.sampleId;
      const sample = SAMPLES.find((s) => s.id === id);
      if (!sample) throw new Refused("unknown-sample", "There is no such sample.");
      return { issueKey: await createIssue(c.projectId, sample.summary, descriptionAdf(sample)) };
    }),
  );

  // Session calls: each validates its payload, makes one store call, and returns the whole PanelState through
  // buildState, so what the caller may see is decided only in readState (src/store/session.ts).
  const session = (name: string, act: (c: Ctx, payload: unknown) => Promise<unknown>) =>
    resolver.define(
      name,
      guard(name, async (req) => {
        const c = ctx(req);
        await act(c, req.payload);
        return stateFor(c);
      }),
    );
  session("startSession", (c, p) => startSession(forgeKv, c.issueKey, c.accountId, parseMode(p)));
  session("claimSeat", (c, p) => claimSeat(forgeKv, c.issueKey, c.accountId, parseSeat(p)));
  session("releaseSeat", (c, p) => releaseSeat(forgeKv, c.issueKey, c.accountId, parseSeat(p)));
  session("submitVotes", (c, p) => submitAndAdvance(forgeKv, c.issueKey, c.accountId, parseSeat(p), parseAnswers(p)));
  session("reveal", (c) => reveal(forgeKv, c.issueKey, c.accountId));
  // T-22. resolve may be called again for the same question until approval; the newest decision wins.
  session("resolve", (c, p) => resolve(forgeKv, c.issueKey, c.accountId, parseResolve(p)));
  session("approveContract", (c) => approveContract(forgeKv, c.issueKey, c.accountId));

  resolver.define(
    "exportGherkin",
    guard("exportGherkin", async (req) => {
      const c = ctx(req);
      return { text: await exportGherkin(forgeKv, c.issueKey) };
    }),
  );

  registerReplay(resolver, guard, ctx); // T-24: getReplay, replayAgainst

  return resolver;
}

/**
 * Creates the issue as the user, so Jira's own permissions apply and the user is the reporter.
 * Issue types: GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes (read:jira-work).
 * Create:      POST /rest/api/3/issue (write:jira-work), returns { id, key, self }.
 *   https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-post
 *   https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestjira/
 */
async function createIssue(projectId: string, summary: string, description: object): Promise<string> {
  const meta = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes`, {
    headers: { Accept: "application/json" },
  });
  if (!meta.ok) {
    console.log(`fork: createmeta ${projectId} answered ${meta.status}: ${await meta.text()}`);
    throw new Refused("cannot-create", "You do not have permission to create issues in this project, so Fork cannot add the sample here.");
  }
  const types = ((await meta.json()) as { issueTypes?: { id: string; subtask?: boolean; hierarchyLevel?: number }[] }).issueTypes ?? [];
  const issuetype = pickIssueType(types);
  if (!issuetype) throw new Refused("cannot-create", "This project has no issue type Fork can use for a sample.");

  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { project: { id: projectId }, issuetype: { id: issuetype }, summary, description } }),
  });
  if (!res.ok) {
    const text = await res.text();
    console.log(`fork: create issue in ${projectId} answered ${res.status}: ${text}`);
    throw new Refused("cannot-create", `Jira did not create the sample issue: ${jiraErrors(text) || `HTTP ${res.status}`}`);
  }
  return ((await res.json()) as { key: string }).key;
}

/** Jira's error body ({ errorMessages: [], errors: { field: message } }) as one short line. */
function jiraErrors(text: string): string {
  try {
    const b = JSON.parse(text) as { errorMessages?: string[]; errors?: Record<string, string> };
    return [...(b.errorMessages ?? []), ...Object.entries(b.errors ?? {}).map(([f, m]) => `${f}: ${m}`)].join("; ").slice(0, 300);
  } catch {
    return "";
  }
}
