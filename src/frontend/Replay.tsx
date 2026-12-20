// T-24: the replay section (DESIGN.md §3 step 10). Shown only when a linked issue that the viewer can open has an
// approved behaviour contract; otherwise it renders nothing. It loads with its own getReplay call and keeps its own
// small timer while a check is running, so the rest of the panel is untouched.
// UI Kit components only, props checked against node_modules/@atlaskit/forge-react-types:
//   https://developer.atlassian.com/platform/forge/ui-kit/components/
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Button, Heading, Inline, SectionMessage, Spinner, Stack, Text, xcss } from "@forge/react";
import type { ReplayView } from "../extract/replay";
import type { ReplayResult } from "../resolvers/replay";
import { call, isFailure } from "./api";

const POLL_MS = 3000;

const card = xcss({
  padding: "space.150",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "border.radius",
});

const outcome = (o: string) => o.replace(/_/g, " ");
const examples = (n: number) => `${n} approved example${n === 1 ? "" : "s"}`;

export function ReplaySlot() {
  const [views, setViews] = useState<ReplayView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState(0); // bumped by a failed poll, so the timer is set again
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  const load = useCallback(async () => {
    const r = await call<ReplayResult>("getReplay");
    if (!alive.current) return;
    if (isFailure(r)) setRetry((n) => n + 1);
    else setViews(r.views);
  }, []);

  useEffect(() => void load(), [load]);

  const running = views.some((v) => v.status === "running");
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(t);
  }, [views, running, retry, load]);

  const run = async (otherKey: string) => {
    setBusy(otherKey);
    setNotice(null);
    const r = await call<ReplayResult>("replayAgainst", { contractIssueKey: otherKey });
    if (!alive.current) return;
    if (isFailure(r)) setNotice(r.message);
    else setViews(r.views);
    setBusy(null);
  };

  if (!views.length) return null;
  return (
    <Stack space="space.200">
      {notice && (
        <SectionMessage appearance="error">
          <Text>{notice}</Text>
        </SectionMessage>
      )}
      {views.map((v) => (
        <ReplayCard key={v.otherKey} v={v} busy={busy} run={run} />
      ))}
    </Stack>
  );
}

function RunButton({ v, busy, run, label }: { v: ReplayView; busy: string | null; run: (k: string) => void; label: string }) {
  return (
    <Inline>
      <Button iconBefore="refresh" isDisabled={busy !== null} onClick={() => run(v.otherKey)}>
        {busy === v.otherKey ? "Starting…" : label}
      </Button>
    </Inline>
  );
}

function ReplayCard({ v, busy, run }: { v: ReplayView; busy: string | null; run: (k: string) => void }) {
  const k = v.otherKey;
  const again = `Check against the approved behaviour of ${k} again`;
  const staleWarning = v.stale && (
    <SectionMessage appearance="warning" title="The text changed after this check">
      <Text>{`This issue or ${k} was edited after the check ran, so the result may be out of date. Run it again to see the current answer.`}</Text>
    </SectionMessage>
  );

  if (v.status === "none") {
    return (
      <Stack space="space.100">
        <Heading size="small">{`Approved behaviour of ${k}`}</Heading>
        <Text>
          {v.stale
            ? `The contract of ${k} was approved again after the last check. Check again to see which of its approved examples this issue would change.`
            : `${k} is linked to this issue and has an approved behaviour contract. Fork can check which of its approved examples this issue would change.`}
        </Text>
        <Inline>
          <Button appearance="primary" isDisabled={busy !== null} onClick={() => run(k)}>
            {busy === k ? "Starting…" : `Check against the approved behaviour of ${k}`}
          </Button>
        </Inline>
        <Text color="color.text.subtle">This usually takes 20 to 40 seconds.</Text>
      </Stack>
    );
  }

  if (v.status === "running") {
    return (
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" label="Checking" />
          <Text weight="bold">{`Checking this issue against the approved behaviour of ${k}.`}</Text>
        </Inline>
        <Text color="color.text.subtle">This usually takes 20 to 40 seconds. The panel updates by itself.</Text>
      </Stack>
    );
  }

  if (v.status === "failed") {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error" title={`Fork could not check against ${k}`}>
          <Text>{v.message ?? "The check failed. Try again."}</Text>
        </SectionMessage>
        <RunButton v={v} busy={busy} run={run} label="Try again" />
      </Stack>
    );
  }

  if (v.status === "unsupported") {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="warning" title={`This issue does not fit the contract of ${k}`}>
          <Text>{`Fork cannot write this issue in the terms of ${k}'s approved contract, so it cannot say which examples would change.`}</Text>
          <Text>{v.message ?? ""}</Text>
        </SectionMessage>
        {staleWarning}
        {v.stale && <RunButton v={v} busy={busy} run={run} label={again} />}
      </Stack>
    );
  }

  const changed = v.changed ?? [];
  const unchanged = v.unchanged ?? [];
  return (
    <Stack space="space.150">
      <Heading size="small">{`Checked against the approved behaviour of ${k}`}</Heading>
      <Text>
        {changed.length
          ? `${changed.length} of ${examples(v.total ?? 0)} would change. ${unchanged.length} stay the same.`
          : `None of the ${examples(v.total ?? 0)} would change.`}
      </Text>
      {changed.length > 0 && (
        <Stack space="space.100">
          {changed.map((c, n) => (
            <Box key={n} xcss={card}>
              <Text>{`${c.text}: was ${outcome(c.was)}, now ${outcome(c.now)}`}</Text>
            </Box>
          ))}
        </Stack>
      )}
      {staleWarning}
      {v.stale && <RunButton v={v} busy={busy} run={run} label={again} />}
      {v.from === "cache" && !v.stale && (
        <Text color="color.text.subtle">This result was saved earlier for this exact text, so no model call was made.</Text>
      )}
    </Stack>
  );
}
