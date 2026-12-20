// T-24: the replay resolver calls. `getReplay` lists the checks the panel can offer on this issue (linked issues that
// have an approved contract and that the user can read); `replayAgainst` { contractIssueKey } starts one.
// fork.ts passes its own guard and ctx, so identity and the issue come from the resolver context like every other call:
//   https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/
import type Resolver from "@forge/resolver";
import type { Request } from "@forge/resolver";
import { ReplayRefusal } from "../extract/replay";
import type { ReplayView } from "../extract/replay";
import { getReplayViews, startReplayCheck } from "../extract/replay-forge";
import { BadRequest } from "./state";
import type { Failure } from "./state";

export type ReplayResult = { views: ReplayView[] } | Failure;

type Guard = <T>(name: string, fn: (req: Request) => Promise<T>) => (req: Request) => Promise<T | Failure>;
type Ctx = (req: Request) => { accountId: string; issueKey: string };

export function registerReplay(resolver: Resolver, guard: Guard, ctx: Ctx): void {
  resolver.define(
    "getReplay",
    guard("getReplay", async (req) => ({ views: await getReplayViews(ctx(req).issueKey) })),
  );

  resolver.define(
    "replayAgainst",
    guard("replayAgainst", async (req) => {
      const c = ctx(req);
      const other = (req.payload as { contractIssueKey?: unknown } | undefined)?.contractIssueKey;
      try {
        await startReplayCheck(c.issueKey, other, c.accountId);
      } catch (err) {
        if (err instanceof ReplayRefusal) throw new BadRequest(err.code, err.message);
        throw err;
      }
      return { views: await getReplayViews(c.issueKey) };
    }),
  );
}
