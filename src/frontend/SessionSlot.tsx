// Screens 5 to 7 of DESIGN.md §11 (T-21): start a team or solo review, seats, questions, waiting, reveal.
// Rendered under the readings once a supported analysis is shown. What the caller may see comes only from
// getState/readState; this file never holds another seat's answers, and a seat's unsent answers live only in
// component state until Submit (a reload discards them, and the panel says so).
// UI Kit, props checked against node_modules/@atlaskit/forge-react-types:
//   RadioGroup: https://developer.atlassian.com/platform/forge/ui-kit/components/radio-group/
//   User (name and avatar from an account id): https://developer.atlassian.com/platform/forge/ui-kit/components/user/
//   Button: https://developer.atlassian.com/platform/forge/ui-kit/components/button/
//   SectionMessage: https://developer.atlassian.com/platform/forge/ui-kit/components/section-message/
import React, { useState } from "react";
import { Box, Button, Heading, Inline, Lozenge, RadioGroup, SectionMessage, Stack, Text, User } from "@forge/react";
import { describeScenario } from "../core/index";
import type { Seat } from "../core/index";
import type { PanelState } from "../resolvers/state";
import type { SessionView } from "../store/session";
import { call, isFailure } from "./api";
import { ResolveSlot } from "./ResolveSlot";
import { Reveal, SOLO_LABEL, card } from "./Reveal";
import { SEAT_NAMES, outcomeLabel } from "./revealText";

const SEATS: Seat[] = ["product", "engineering", "qa"];

export type SessionSlotProps = {
  /** The whole getState result; `state.session` is null until a session is started. */
  state: PanelState;
  /** Re-reads getState and re-renders the panel. */
  refresh: () => Promise<void>;
  /** Shows a PanelState a resolver returned, without another getState call. */
  apply: (s: PanelState) => void;
};

/** Resolves to the new state, or null after a refusal (already shown as a notice). */
type Run = (key: string, name: string, payload?: Record<string, unknown>) => Promise<PanelState | null>;

export function SessionSlot({ state, refresh, apply }: SessionSlotProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Unsent answers for one seat. Cleared on submit and release, ignored once the active seat changes.
  const [draft, setDraft] = useState<{ seat: Seat | null; answers: Record<string, string> }>({ seat: null, answers: {} });

  const run: Run = async (key, name, payload) => {
    setBusy(key);
    setNotice(null);
    const r = await call<PanelState>(name, payload);
    if (isFailure(r)) {
      setNotice(r.message);
      await refresh();
    } else apply(r);
    setBusy(null);
    return isFailure(r) ? null : r;
  };

  // Someone else started a review first: startSession returns theirs, possibly in the other mode (HARDENING D18).
  const start = async (mode: "team" | "solo") => {
    const r = await run(mode, "startSession", { mode });
    if (r?.session && r.session.startedBy !== r.accountId) setNotice("A review had already started, so you joined it.");
  };

  const s = state.session;
  const notes = notice && (
    <SectionMessage appearance="warning">
      <Text>{notice}</Text>
    </SectionMessage>
  );

  // No session, or one made from an earlier version of the text: offer a new one.
  if (!s || s.hash !== state.job?.hash) {
    const n = state.analysis?.supported ? state.analysis.stats.questions : 0;
    return (
      <Stack space="space.150">
        {notes}
        <Start n={n} replaces={!!s} busy={busy} start={start} />
      </Stack>
    );
  }

  if (s.status !== "voting") {
    return (
      <Stack space="space.200">
        {notes}
        <Reveal s={s} me={state.accountId} />
        <ResolveSlot state={state} refresh={refresh} apply={apply} />
      </Stack>
    );
  }

  const me = state.accountId;
  const active = SEATS.find((seat) => s.seats[seat].accountId === me && !s.seats[seat].submitted);
  const answers = active && draft.seat === active ? draft.answers : {};

  return (
    <Stack space="space.200">
      <Heading size="small">Answer the questions</Heading>
      {s.mode === "solo" && (
        <SectionMessage appearance="information">
          <Text>{SOLO_LABEL}</Text>
        </SectionMessage>
      )}
      {notes}
      <Seats s={s} me={me} busy={busy} run={run} onRelease={() => setDraft({ seat: null, answers: {} })} />
      {active ? (
        <Questions
          s={s}
          seat={active}
          answers={answers}
          busy={busy}
          onAnswer={(id, value) =>
            setDraft((d) => ({ seat: active, answers: { ...(d.seat === active ? d.answers : {}), [id]: value } }))
          }
          onSubmit={async () => {
            const picked = Object.fromEntries(s.questions.map((q) => [q.id, answers[q.id]]));
            if (await run("submit", "submitVotes", { seat: active, answers: picked })) setDraft({ seat: null, answers: {} });
          }}
        />
      ) : (
        <Waiting s={s} me={me} busy={busy} run={run} />
      )}
    </Stack>
  );
}

function Start({ n, replaces, busy, start }: { n: number; replaces: boolean; busy: string | null; start: (mode: "team" | "solo") => void }) {
  if (n === 0) return <Text>The readings never give different outcomes, so there is nothing to ask.</Text>;
  return (
    <Stack space="space.150">
      <Heading size="small">Ask your team</Heading>
      <Text>
        {`Product, Engineering and QA each answer the ${n === 1 ? "question" : `${n} questions`} on their own. Nobody sees anyone else's answers until they are revealed.`}
      </Text>
      {replaces && (
        <Text color="color.text.subtle">
          The requirement changed since the last review started. A new review replaces it and its answers.
        </Text>
      )}
      <Inline space="space.100" shouldWrap>
        <Button appearance="primary" isDisabled={busy !== null} onClick={() => void start("team")}>
          {busy === "team" ? "Starting…" : "With my team"}
        </Button>
        <Button isDisabled={busy !== null} onClick={() => void start("solo")}>
          {busy === "solo" ? "Starting…" : "Solo review"}
        </Button>
      </Inline>
      <Text color="color.text.subtle">{`${SOLO_LABEL}. Good for trying Fork alone; the reveal then shows which reading your answers match.`}</Text>
    </Stack>
  );
}

function Seats({ s, me, busy, run, onRelease }: { s: SessionView; me: string; busy: string | null; run: Run; onRelease: () => void }) {
  const holdsOne = SEATS.some((seat) => s.seats[seat].accountId === me);
  return (
    <Stack space="space.100">
      {SEATS.map((seat) => {
        const v = s.seats[seat];
        const mine = v.accountId === me;
        return (
          <Inline key={seat} space="space.100" alignBlock="center" shouldWrap>
            <Text weight="bold">{SEAT_NAMES[seat]}</Text>
            {v.accountId ? <User accountId={v.accountId} /> : <Text color="color.text.subtle">No one yet</Text>}
            {mine && s.mode === "team" && <Text color="color.text.subtle">(you)</Text>}
            <Lozenge appearance={v.submitted ? "success" : v.accountId ? "inprogress" : "default"}>
              {v.submitted ? "Submitted" : v.accountId ? "Answering" : "Open"}
            </Lozenge>
            {s.mode === "team" && !v.accountId && !holdsOne && (
              <Button spacing="compact" isDisabled={busy !== null} onClick={() => void run(`claim-${seat}`, "claimSeat", { seat })}>
                {busy === `claim-${seat}` ? "Taking…" : "Take this seat"}
              </Button>
            )}
            {s.mode === "team" && mine && !v.submitted && (
              <Button
                spacing="compact"
                isDisabled={busy !== null}
                onClick={async () => {
                  if (await run("release", "releaseSeat", { seat })) onRelease();
                }}
              >
                {busy === "release" ? "Releasing…" : "Release"}
              </Button>
            )}
          </Inline>
        );
      })}
    </Stack>
  );
}

function Questions(p: {
  s: SessionView;
  seat: Seat;
  answers: Record<string, string>;
  busy: string | null;
  onAnswer: (questionId: string, value: string) => void;
  onSubmit: () => void;
}) {
  const { s, seat, answers, busy } = p;
  const total = s.questions.length;
  const left = s.questions.filter((q) => !answers[q.id]).length;
  return (
    <Stack space="space.200">
      <Heading size="xsmall">{`Answering as ${SEAT_NAMES[seat]}`}</Heading>
      <Text>For each situation, pick what the software should do, as you understand the requirement.</Text>
      {s.questions.map((q, n) => (
        <Box key={q.id} xcss={card}>
          <Stack space="space.100">
            <Text size="small" color="color.text.subtle">{`Question ${n + 1} of ${total}`}</Text>
            <Text weight="medium">{describeScenario(s.vocabulary, q.scenario)}</Text>
            <RadioGroup
              name={`fork-${seat}-${q.id}`}
              options={s.vocabulary.outcomes.map((o) => ({ name: `fork-${seat}-${q.id}`, value: o, label: outcomeLabel(o) }))}
              value={answers[q.id] ?? null}
              isDisabled={busy !== null}
              onChange={(e) => {
                const v = e.target?.value;
                if (typeof v === "string") p.onAnswer(q.id, v);
              }}
            />
          </Stack>
        </Box>
      ))}
      <Inline>
        <Button appearance="primary" isDisabled={left > 0 || busy !== null} onClick={p.onSubmit}>
          {busy === "submit" ? "Submitting…" : `Submit ${SEAT_NAMES[seat]}'s answers`}
        </Button>
      </Inline>
      <Text color="color.text.subtle">
        {`${left ? `${left} of ${total} still to answer. ` : ""}Answers are saved only when you submit, and cannot change after that.`}
      </Text>
    </Stack>
  );
}

function Waiting({ s, me, busy, run }: { s: SessionView; me: string; busy: string | null; run: Run }) {
  const inCount = SEATS.filter((seat) => s.seats[seat].submitted).length;
  const open = SEATS.find((seat) => !s.seats[seat].accountId);
  const starter = s.startedBy === me;
  const holds = SEATS.some((seat) => s.seats[seat].accountId === me);
  const revealButton = (label: string) => (
    <Inline>
      <Button appearance="primary" isDisabled={busy !== null} onClick={() => void run("reveal", "reveal")}>
        {busy === "reveal" ? "Revealing…" : label}
      </Button>
    </Inline>
  );

  if (inCount === 3) {
    return (
      <Stack space="space.100">
        <Text>All three seats are in. Anyone can reveal the answers.</Text>
        {revealButton("Reveal answers")}
      </Stack>
    );
  }
  return (
    <Stack space="space.150">
      <Text>{`${inCount} of 3 seats have submitted. Answers stay hidden until someone clicks Reveal.`}</Text>
      {s.mode === "solo" && starter && open && (
        <Inline>
          <Button appearance="primary" isDisabled={busy !== null} onClick={() => void run(`claim-${open}`, "claimSeat", { seat: open })}>
            {busy === `claim-${open}` ? "Opening…" : `Answer as ${SEAT_NAMES[open]}`}
          </Button>
        </Inline>
      )}
      {s.mode === "solo" && !starter && <Text color="color.text.subtle">Only the person who started this solo review answers.</Text>}
      {s.mode === "team" && !holds && open && <Text color="color.text.subtle">Take an open seat above to answer.</Text>}
      {inCount === 2 && starter && (
        <Stack space="space.100">
          <Text>You started this review, so you can reveal now with two seats in, or wait for the third.</Text>
          {revealButton("Reveal now")}
        </Stack>
      )}
      {inCount === 2 && !starter && (
        <Text color="color.text.subtle">The person who started this review can reveal now, or wait for the third seat.</Text>
      )}
    </Stack>
  );
}
