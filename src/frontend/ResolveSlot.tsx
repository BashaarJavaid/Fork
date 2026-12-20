// Screen 8 of DESIGN.md §11 (T-22): settle each disagreement, then approve. Rendered directly under the reveal once
// a session is revealed or resolved; renders nothing once the contract is approved (status "resolved"): the
// contract itself is ContractSlot (Contract.tsx), which the panel shows whenever a contract exists.
// A decision may be changed until approval: the store's resolve() overwrites session.decisions[questionId].
// UI Kit, props checked against node_modules/@atlaskit/forge-react-types (onChange gets a SerialisableEvent;
// the value is e.target.value for both RadioGroup and TextArea, the same pattern as SessionSlot's questions):
//   RadioGroup: https://developer.atlassian.com/platform/forge/ui-kit/components/radio-group/
//   TextArea:   https://developer.atlassian.com/platform/forge/ui-kit/components/text-area/
//   User:       https://developer.atlassian.com/platform/forge/ui-kit/components/user/
//   Button:     https://developer.atlassian.com/platform/forge/ui-kit/components/button/
import React, { useState } from "react";
import { Box, Button, Heading, Inline, Label, Lozenge, RadioGroup, SectionMessage, Stack, Text, TextArea, User } from "@forge/react";
import { describeScenario } from "../core/index";
import type { Question } from "../core/index";
import type { PanelState } from "../resolvers/state";
import type { SessionView } from "../store/session";
import { call, isFailure } from "./api";
import { NOTE_MAX, disagreed, openQuestions, seatAnswersLine, when } from "./contractText";
import { card } from "./Reveal";
import { outcomeLabel } from "./revealText";

export type ResolveSlotProps = {
  /** The whole getState result; `state.session` is non-null and revealed, with agreement and matches. */
  state: PanelState;
  /** Re-reads getState. Use it after a failed call, to show the latest state. */
  refresh: () => Promise<void>;
  /** Shows a PanelState a resolver returned (resolve, approveContract) without another getState call. */
  apply: (s: PanelState) => void;
};

type Run = (key: string, name: string, payload?: Record<string, unknown>) => Promise<boolean>;

export function ResolveSlot({ state, refresh, apply }: ResolveSlotProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const s = state.session;
  if (!s || s.status !== "revealed") return null;

  const run: Run = async (key, name, payload) => {
    setBusy(key);
    setNotice(null);
    const r = await call<PanelState>(name, payload);
    const ok = !isFailure(r);
    if (isFailure(r)) {
      setNotice(r.error === "unresolved" ? "Resolve every disagreement before approving." : r.message);
      await refresh();
    } else apply(r);
    setBusy(null);
    return ok;
  };

  const ids = disagreed(s);
  const open = openQuestions(s).length;
  const n = (id: string) => s.questions.findIndex((q) => q.id === id) + 1;

  return (
    <Stack space="space.200">
      {ids.length > 0 && (
        <Stack space="space.075">
          <Heading size="small">Settle the disagreements</Heading>
          <Text>For each question the seats answered differently, pick what the software should do and say why.</Text>
        </Stack>
      )}
      {ids.map((id) => (
        <Resolve key={id} s={s} q={s.questions.find((q) => q.id === id)!} n={n(id)} busy={busy} run={run} />
      ))}
      {notice && (
        <SectionMessage appearance="warning">
          <Text>{notice}</Text>
        </SectionMessage>
      )}
      <Stack space="space.100">
        <Text>
          {ids.length === 0
            ? "Every seat gave the same answers, so there is nothing to settle."
            : open
              ? `${open} of ${ids.length} ${ids.length === 1 ? "disagreement" : "disagreements"} still to settle before you can approve.`
              : "Every disagreement is settled."}
        </Text>
        <Inline>
          <Button appearance="primary" isDisabled={open > 0 || busy !== null} onClick={() => void run("approve", "approveContract")}>
            {busy === "approve" ? "Approving…" : "Approve as the behaviour contract"}
          </Button>
        </Inline>
        <Text color="color.text.subtle">
          Approving saves every question with its agreed or settled outcome as this issue's behaviour contract. Anyone who can see the
          issue sees it, and coding agents can fetch it.
        </Text>
      </Stack>
    </Stack>
  );
}

function Resolve({ s, q, n, busy, run }: { s: SessionView; q: Question; n: number; busy: string | null; run: Run }) {
  const decision = s.decisions[q.id];
  const [editing, setEditing] = useState(!decision);
  const [outcome, setOutcome] = useState<string | null>(decision?.outcome ?? null);
  const [note, setNote] = useState(decision?.note ?? "");
  const key = `resolve-${q.id}`;
  const fieldId = `fork-note-${q.id}`;

  return (
    <Box xcss={card}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Text size="small" color="color.text.subtle">{`Question ${n}`}</Text>
          <Lozenge appearance={decision ? "inprogress" : "removed"}>{decision ? "Settled" : "Disagreed"}</Lozenge>
        </Inline>
        <Text weight="medium">{describeScenario(s.vocabulary, q.scenario)}</Text>
        <Text color="color.text.subtle">{seatAnswersLine(s, q.id)}</Text>

        {decision && !editing && (
          <Stack space="space.075">
            <Text>
              <Text>{"Decided: "}</Text>
              <Text weight="bold">{outcomeLabel(decision.outcome)}</Text>
            </Text>
            {decision.note && <Text>{`Why: ${decision.note}`}</Text>}
            <Inline space="space.075" alignBlock="center" shouldWrap>
              <Text color="color.text.subtle">By</Text>
              <User accountId={decision.by} />
              <Text color="color.text.subtle">{`on ${when(decision.at)}`}</Text>
            </Inline>
            <Inline>
              <Button spacing="compact" isDisabled={busy !== null} onClick={() => setEditing(true)}>
                Change
              </Button>
            </Inline>
          </Stack>
        )}

        {editing && (
          <Stack space="space.100">
            <RadioGroup
              name={`fork-resolve-${q.id}`}
              options={s.vocabulary.outcomes.map((o) => ({ name: `fork-resolve-${q.id}`, value: o, label: outcomeLabel(o) }))}
              value={outcome}
              isDisabled={busy !== null}
              onChange={(e) => {
                const v = e.target?.value;
                if (typeof v === "string") setOutcome(v);
              }}
            />
            <Label labelFor={fieldId}>Why (optional)</Label>
            <TextArea
              id={fieldId}
              name={fieldId}
              value={note}
              maxLength={NOTE_MAX}
              minimumRows={2}
              placeholder="Say why, so the contract explains itself."
              isDisabled={busy !== null}
              onChange={(e) => {
                const v = e.target?.value;
                if (typeof v === "string") setNote(v.slice(0, NOTE_MAX));
              }}
            />
            <Text size="small" color="color.text.subtle">{`Up to ${NOTE_MAX} characters. The note is shown in the contract.`}</Text>
            <Inline space="space.100">
              <Button
                appearance="primary"
                isDisabled={!outcome || busy !== null}
                onClick={async () => {
                  if (await run(key, "resolve", { questionId: q.id, outcome, note })) setEditing(false);
                }}
              >
                {busy === key ? "Saving…" : "Save"}
              </Button>
              {decision && (
                <Button
                  appearance="subtle"
                  isDisabled={busy !== null}
                  onClick={() => {
                    setOutcome(decision.outcome);
                    setNote(decision.note);
                    setEditing(false);
                  }}
                >
                  Cancel
                </Button>
              )}
            </Inline>
          </Stack>
        )}
      </Stack>
    </Box>
  );
}
