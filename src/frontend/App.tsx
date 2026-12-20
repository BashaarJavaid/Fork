// The panel shell (T-20): reads getState, renders the screen for the current status, polls while a job is in flight
// and (T-21) while a review session is collecting answers, so a second browser sees claims and submissions.
// jira:issuePanel: https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-issue-panel/
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button, Inline, Link, SectionMessage, Spinner, Stack, Text } from "@forge/react";
import type { AnalyzeResult, CreateSampleResult } from "../resolvers/fork";
import type { PanelState } from "../resolvers/state";
import { call, isFailure } from "./api";
import { AnalyzeAgain, Analyzing, Empty, Failed, Interpretations, Unsupported } from "./screens";
import type { Actions } from "./screens";
import { SessionSlot } from "./SessionSlot";
import { ContractSlot } from "./Contract";
import { ReplaySlot } from "./Replay"; // T-24

const POLL_MS = 2500;
const SESSION_POLL_MS = 4500;

export function App() {
  const [state, setState] = useState<PanelState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0); // bumped by a failed poll, so the poll timer is set again
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [created, setCreated] = useState<{ issueKey: string; title: string } | null>(null);
  const alive = useRef(true);
  // Set on every mount: StrictMode mounts, unmounts and mounts again in development.
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  // Every state change bumps seq; a getState answer that started before a newer change is dropped, so a slow poll
  // can never undo a seat claim or submission that has already been shown.
  const seq = useRef(0);
  const apply = useCallback((s: PanelState) => {
    seq.current++;
    setState(s);
    setLoadError(null);
  }, []);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const r = await call<PanelState>("getState");
    if (!alive.current || mine !== seq.current) return;
    if (isFailure(r)) {
      setLoadError(r.message);
      setRetry((n) => n + 1);
    } else {
      setState(r);
      setLoadError(null);
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);

  // One timer per in-flight state; each new state from refresh() sets the next. Cleared on change and unmount.
  const status = state?.job?.status;
  const voting = state?.session?.status === "voting" && state.session.hash === state.job?.hash;
  useEffect(() => {
    const ms = status === "queued" || status === "running" ? POLL_MS : voting ? SESSION_POLL_MS : 0;
    if (!ms) return;
    const t = setTimeout(() => void refresh(), ms);
    return () => clearTimeout(t);
  }, [state, status, voting, refresh, retry]);

  const actions: Actions = {
    busy,
    analyze: async () => {
      setBusy("analyze");
      setNotice(null);
      const r = await call<AnalyzeResult>("analyze");
      if (isFailure(r)) setNotice(r.message);
      await refresh();
      if (alive.current) setBusy(null);
    },
    createSample: async (id) => {
      setBusy(id);
      setNotice(null);
      setCreated(null);
      const r = await call<CreateSampleResult>("createSample", { sampleId: id });
      if (!alive.current) return;
      if (isFailure(r)) setNotice(r.message);
      else setCreated({ issueKey: r.issueKey, title: state?.samples.find((s) => s.id === id)?.title ?? "Sample" });
      setBusy(null);
    },
  };

  if (!state) {
    if (loadError) {
      return (
        <SectionMessage appearance="error" title="Fork could not load">
          <Text>{loadError}</Text>
          <Button onClick={() => void refresh()}>Try again</Button>
        </SectionMessage>
      );
    }
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Loading" />
        <Text>Loading Fork…</Text>
      </Inline>
    );
  }

  return (
    <Stack space="space.200">
      {loadError && (
        <SectionMessage appearance="warning">
          <Text>{`Fork could not refresh: ${loadError} It will keep trying.`}</Text>
        </SectionMessage>
      )}
      {notice && (
        <SectionMessage appearance="error">
          <Text>{notice}</Text>
        </SectionMessage>
      )}
      {created && (
        <SectionMessage appearance="success" title={`Created ${created.issueKey}`}>
          <Text>
            <Link href={`/browse/${created.issueKey}`}>{`Open ${created.issueKey}`}</Link>
            {` (${created.title}), then click Analyze in its Fork panel.`}
          </Text>
        </SectionMessage>
      )}
      <Screen state={state} actions={actions} refresh={refresh} apply={apply} />
      {!state.analysis?.supported && <ContractSlot state={state} />}
      <ReplaySlot />
    </Stack>
  );
}

function Screen(props: { state: PanelState; actions: Actions; refresh: () => Promise<void>; apply: (s: PanelState) => void }) {
  const { state, actions, refresh, apply } = props;
  const { job, analysis } = state;
  if (!job) return <Empty state={state} actions={actions} />;
  if (job.status === "queued" || job.status === "running") return <Analyzing state={state} actions={actions} />;
  if (job.status === "failed" || !analysis) return <Failed state={state} actions={actions} />;
  if (!analysis.supported) return <Unsupported state={state} reason={analysis.reason} actions={actions} />;
  return (
    <Stack space="space.200">
      <Interpretations state={state} analysis={analysis} />
      <SessionSlot state={state} refresh={refresh} apply={apply} />
      <ContractSlot state={state} />
      {state.session && state.session.hash === job.hash && (
        <Text color="color.text.subtle">
          If you edit the requirement and analyze again, Fork asks new questions and this review's answers are set aside.
        </Text>
      )}
      <AnalyzeAgain actions={actions} label="Analyze again after an edit" />
    </Stack>
  );
}
