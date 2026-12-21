// Screens 1 to 4 of DESIGN.md §11. UI Kit components only:
//   https://developer.atlassian.com/platform/forge/ui-kit/components/  (prop names checked against node_modules/@atlaskit/forge-react-types)
//   Link (relative href): https://developer.atlassian.com/platform/forge/ui-kit/components/link/
//   xcss on Box:          https://developer.atlassian.com/platform/forge/ui-kit/components/xcss/
import React from "react";
import { Box, Button, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, xcss } from "@forge/react";
import type { Basis, Interpretation } from "../core/index";
import type { AnalysisView, PanelState } from "../resolvers/state";

const CAN_MODEL =
  "Fork can model requirements where conditions decide an outcome: eligibility, limits, day counts, approvals, pricing tiers.";

const card = xcss({
  padding: "space.150",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "border.radius",
});

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export type Actions = {
  analyze: () => void;
  createSample: (id: string) => void;
  /** "analyze", a sample id, or null. */
  busy: string | null;
};

export function SampleButtons({ samples, actions }: { samples: PanelState["samples"]; actions: Actions }) {
  if (!samples.length) return null;
  return (
    <Stack space="space.100">
      <Text>No requirement handy? Create a sample issue in this project, then open it and click Analyze.</Text>
      <Inline space="space.100" shouldWrap>
        {samples.map((s) => (
          <Button key={s.id} iconBefore="add" isDisabled={actions.busy !== null} onClick={() => actions.createSample(s.id)}>
            {actions.busy === s.id ? "Creating…" : `Create sample: ${s.title}`}
          </Button>
        ))}
      </Inline>
    </Stack>
  );
}

export function Empty({ state, actions }: { state: PanelState; actions: Actions }) {
  return (
    <Stack space="space.200">
      <Text>
        Fork finds where people could read this requirement differently. It turns each difference into a concrete example
        your team answers before anyone builds it.
      </Text>
      <Inline>
        <Button appearance="primary" isDisabled={actions.busy !== null} onClick={actions.analyze}>
          {actions.busy === "analyze" ? "Starting…" : "Analyze this requirement"}
        </Button>
      </Inline>
      <Text color="color.text.subtle">{CAN_MODEL}</Text>
      <SampleButtons samples={state.samples} actions={actions} />
    </Stack>
  );
}

/** After this long, the spinner adds guidance and the sample buttons (HARDENING D12). */
const LONG_WAIT_MS = 120_000;

export function Analyzing({ state, actions }: { state: PanelState; actions: Actions }) {
  const started = Date.parse(state.job?.startedAt ?? "");
  const long = Date.now() - started > LONG_WAIT_MS;
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" label="Analyzing" />
        <Text weight="bold">Reading the requirement and proposing the ways it could be read.</Text>
      </Inline>
      <Text>This usually takes 20 to 40 seconds, sometimes up to a minute.</Text>
      <Text color="color.text.subtle">You can leave this panel open. It updates by itself.</Text>
      {long && (
        <Text>
          This is taking longer than usual. The panel keeps checking; after 16 minutes Fork stops waiting and you can try again.
          Meanwhile a sample needs no analysis:
        </Text>
      )}
      {long && <SampleButtons samples={state.samples} actions={actions} />}
    </Stack>
  );
}

export function AnalyzeAgain({ actions, label }: { actions: Actions; label: string }) {
  return (
    <Inline>
      <Button iconBefore="refresh" isDisabled={actions.busy !== null} onClick={actions.analyze}>
        {actions.busy === "analyze" ? "Starting…" : label}
      </Button>
    </Inline>
  );
}

export function Failed({ state, actions }: { state: PanelState; actions: Actions }) {
  return (
    <Stack space="space.200">
      <SectionMessage appearance="error" title="Fork could not finish the analysis">
        <Text>{state.job?.error ?? "The analysis failed. Try Analyze again."}</Text>
      </SectionMessage>
      <AnalyzeAgain actions={actions} label="Try again" />
      <Text color="color.text.subtle">{CAN_MODEL}</Text>
      <SampleButtons samples={state.samples} actions={actions} />
    </Stack>
  );
}

export function Unsupported({ state, reason, actions }: { state: PanelState; reason: string; actions: Actions }) {
  return (
    <Stack space="space.200">
      <SectionMessage appearance="warning" title="Fork cannot model this requirement">
        <Text>{reason}</Text>
      </SectionMessage>
      <Text>{CAN_MODEL} Edit the description and analyze again, or try a sample.</Text>
      <AnalyzeAgain actions={actions} label="Analyze again" />
      <SourceNotice state={state} />
      <SampleButtons samples={state.samples} actions={actions} />
    </Stack>
  );
}

/** Says when no model call was made for what is shown (DESIGN.md §10.4). */
export function SourceNotice({ state }: { state: PanelState }) {
  if (state.job?.from === "sample") {
    return <Text color="color.text.subtle">This is Fork's saved analysis of a sample requirement, so no model call was made.</Text>;
  }
  if (state.job?.from === "cache") {
    return <Text color="color.text.subtle">This analysis was saved earlier for this exact text, so no model call was made.</Text>;
  }
  return null;
}

function BasisLine({ b }: { b: Basis }) {
  if (b.kind === "assumption") {
    return (
      <Stack space="space.025">
        <Inline>
          <Lozenge appearance="moved">Assumption</Lozenge>
        </Inline>
        <Text>{b.text}</Text>
      </Stack>
    );
  }
  return (
    <Text>
      <Text as="em">“{b.quote}”</Text>{" "}
      {b.kind === "issue" ? (
        <Text color="color.text.subtle">(this issue)</Text>
      ) : (
        <Text color="color.text.subtle">
          (<Link href={`/browse/${b.key}`}>{b.key}</Link>)
        </Text>
      )}
    </Text>
  );
}

function ReadingCard({ i }: { i: Interpretation }) {
  return (
    <Box xcss={card}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance="new">{`Reading ${i.id}`}</Lozenge>
          <Heading size="xsmall">{i.title}</Heading>
        </Inline>
        <Text>{i.summary}</Text>
        <Stack space="space.050">
          <Text size="small" weight="bold">Why it is plausible</Text>
          {i.basis.map((b, n) => (
            <BasisLine key={n} b={b} />
          ))}
        </Stack>
      </Stack>
    </Box>
  );
}

export function Interpretations({
  state,
  analysis,
}: {
  state: PanelState;
  analysis: Extract<AnalysisView, { supported: true }>;
}) {
  const { stats, interpretations } = analysis;
  return (
    <Stack space="space.200">
      <Heading size="small">{`${plural(interpretations.length, "way", "ways")} to read this requirement`}</Heading>
      <SourceNotice state={state} />
      {(state.job?.warnings ?? []).map((w, n) => (
        <Text key={n} color="color.text.warning">{w}</Text>
      ))}
      {interpretations.map((i) => (
        <ReadingCard key={i.id} i={i} />
      ))}
      <Text>
        {`Fork checked ${plural(stats.total, "scenario", "scenarios")}. The readings give different outcomes in ${stats.divergent} of them. Fork chose ${plural(stats.questions, "question that tells", "questions that tell")} the readings apart.`}
      </Text>
      {stats.equivalent.map(([a, b]) => (
        <Text key={`${a}-${b}`} color="color.text.subtle">
          {`Reading ${a} and reading ${b} give the same outcome in every scenario, so no question can separate them.`}
        </Text>
      ))}
    </Stack>
  );
}
