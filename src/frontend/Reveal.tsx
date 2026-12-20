// Screen 7 of DESIGN.md §11: the reveal. One block per question instead of a table: the issue panel is about
// 600 px wide, and a scenario sentence beside three seat columns and a readings column would wrap into an
// unreadable strip. Each block: question number and an Agreed/Disagreed lozenge (text, not colour alone), the
// scenario sentence, one line with the three seats' answers, and a subtle line with what each reading predicts.
//   Lozenge: https://developer.atlassian.com/platform/forge/ui-kit/components/lozenge/
//   Box/xcss: https://developer.atlassian.com/platform/forge/ui-kit/components/xcss/
import React from "react";
import { Box, Heading, Inline, Lozenge, Stack, Text, xcss } from "@forge/react";
import { describeScenario } from "../core/index";
import type { Question, Seat } from "../core/index";
import type { SessionView } from "../store/session";
import { SEAT_NAMES, agreedAnswers, outcomeLabel, seatMatchLine, soloSummary } from "./revealText";

const SEATS: Seat[] = ["product", "engineering", "qa"];
export const SOLO_LABEL = "Solo review: one person answering as each role";

export const card = xcss({
  padding: "space.150",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "border.radius",
});

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function QuestionResult({ s, q, n, agreed }: { s: SessionView; q: Question; n: number; agreed: boolean }) {
  return (
    <Box xcss={card}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Text size="small" color="color.text.subtle">{`Question ${n}`}</Text>
          <Lozenge appearance={agreed ? "success" : "removed"}>{agreed ? "Agreed" : "Disagreed"}</Lozenge>
        </Inline>
        <Text weight="medium">{describeScenario(s.vocabulary, q.scenario)}</Text>
        <Inline space="space.200" rowSpace="space.050" shouldWrap>
          {SEATS.map((seat) => (
            <Text key={seat}>
              <Text color="color.text.subtle">{`${SEAT_NAMES[seat]}: `}</Text>
              <Text weight="bold">{outcomeLabel(s.seats[seat].answers?.[q.id] ?? "no answer")}</Text>
            </Text>
          ))}
        </Inline>
        <Text size="small" color="color.text.subtle">
          {s.interpretations.map((i) => `Reading ${i.id}: ${outcomeLabel(q.outcomes[i.id])}`).join("  ·  ")}
        </Text>
      </Stack>
    </Box>
  );
}

export function Reveal({ s, me }: { s: SessionView; me: string }) {
  const ag = s.agreement;
  if (!ag) return <Text>The answers are revealed, but Fork could not read them. Reload the page.</Text>;
  const solo = s.mode === "solo";
  const summary =
    solo && ag.agreed === ag.total
      ? soloSummary(s.questions, s.interpretations, agreedAnswers(s.questions, s.seats), s.startedBy === me ? "Your answers" : "The answers")
      : null;
  const inCount = SEATS.filter((seat) => s.seats[seat].submitted).length;
  const differ = ag.total - ag.agreed;

  return (
    <Stack space="space.200">
      <Stack space="space.075">
        <Heading size="medium">{`Agreed on ${ag.agreed} of ${ag.total}`}</Heading>
        {summary?.map((line, n) => (
          <Text key={n} weight={n === 0 ? "bold" : "regular"}>
            {line}
          </Text>
        ))}
        {!summary && differ > 0 && (
          <Text>{`The answers differ on ${plural(differ, "question", "questions")}. ${differ === 1 ? "That is a place" : "Each is a place"} where people would have built different things.`}</Text>
        )}
        {solo && <Text color="color.text.subtle">{SOLO_LABEL}</Text>}
        {inCount < 3 && <Text color="color.text.subtle">{`Revealed with ${inCount} of 3 seats in.`}</Text>}
      </Stack>
      {s.questions.map((q, n) => (
        <QuestionResult key={q.id} s={s} q={q} n={n + 1} agreed={ag.perQuestion[q.id]} />
      ))}
      <Stack space="space.050">
        <Heading size="xsmall">Which readings each seat's answers match</Heading>
        {SEATS.map((seat) => (
          <Text key={seat}>{seatMatchLine(seat, s.matches?.[seat])}</Text>
        ))}
      </Stack>
    </Stack>
  );
}
