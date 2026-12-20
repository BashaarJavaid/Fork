// Screen 9 of DESIGN.md §11 (T-22): the approved behaviour contract. Shown whenever `state.contract` exists, for
// anyone who can see the issue, including while a newer review of edited text is under way.
// UI Kit, props checked against node_modules/@atlaskit/forge-react-types:
//   CodeBlock:      https://developer.atlassian.com/platform/forge/ui-kit/components/code-block/
//   Lozenge:        https://developer.atlassian.com/platform/forge/ui-kit/components/lozenge/
//   SectionMessage: https://developer.atlassian.com/platform/forge/ui-kit/components/section-message/
//   User:           https://developer.atlassian.com/platform/forge/ui-kit/components/user/
import React, { useState } from "react";
import { Box, Button, CodeBlock, Heading, Inline, Lozenge, SectionMessage, Stack, Text, User } from "@forge/react";
import type { ExportGherkinResult } from "../resolvers/fork";
import type { PanelState } from "../resolvers/state";
import { call, isFailure } from "./api";
import { MCP_ENDPOINT_HINT, agentHint, contractReadingsLine, exampleLine, textChangedSinceApproval, when } from "./contractText";
import { card } from "./Reveal";
import type { Actions } from "./screens";

export function ContractSlot({ state, actions }: { state: PanelState; actions: Actions }) {
  const [gherkin, setGherkin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const c = state.contract;
  if (!c) return null;
  const v = c.contract.vocabulary;
  const changed = textChangedSinceApproval(state);

  const exportIt = async () => {
    setBusy(true);
    setNotice(null);
    const r = await call<ExportGherkinResult>("exportGherkin");
    if (isFailure(r)) setNotice(r.message);
    else setGherkin(r.text);
    setBusy(false);
  };

  return (
    <Stack space="space.200">
      <Stack space="space.075">
        <Heading size="medium">Behaviour contract</Heading>
        <Inline space="space.075" alignBlock="center" shouldWrap>
          <Text color="color.text.subtle">Approved by</Text>
          <User accountId={c.approvedBy} />
          <Text color="color.text.subtle">{`on ${when(c.approvedAt)}.`}</Text>
        </Inline>
      </Stack>

      {changed && (
        <SectionMessage appearance="warning" title="The requirement changed after approval">
          <Text>
            The issue text was analyzed again and differs from the text this contract was approved against. Review the new questions and
            approve again to replace it.
          </Text>
        </SectionMessage>
      )}

      <Stack space="space.100">
        {c.contract.examples.map((e, n) => (
          <Box key={n} xcss={card}>
            <Stack space="space.075">
              <Inline space="space.100" alignBlock="center">
                <Text size="small" color="color.text.subtle">{`Example ${n + 1}`}</Text>
                <Lozenge appearance={e.source === "agreed" ? "success" : "inprogress"}>{e.source === "agreed" ? "Agreed" : "Resolved"}</Lozenge>
              </Inline>
              <Text weight="medium">{exampleLine(v, e)}</Text>
              {e.note && <Text color="color.text.subtle">{`Why: ${e.note}`}</Text>}
            </Stack>
          </Box>
        ))}
      </Stack>

      <Text>{contractReadingsLine(c, state.session)}</Text>

      <Stack space="space.100">
        <Inline space="space.100" shouldWrap>
          <Button isDisabled={busy} onClick={() => void (gherkin ? setGherkin(null) : exportIt())}>
            {busy ? "Exporting…" : gherkin ? "Hide Gherkin" : "Export as Gherkin"}
          </Button>
        </Inline>
        {notice && (
          <SectionMessage appearance="warning">
            <Text>{notice}</Text>
          </SectionMessage>
        )}
        {gherkin && (
          <Stack space="space.075">
            <Text color="color.text.subtle">One scenario per example. Select the text to copy it.</Text>
            <CodeBlock language="gherkin" text={gherkin} showLineNumbers={false} />
          </Stack>
        )}
      </Stack>

      <Text color="color.text.subtle">{agentHint(state.issueKey)}</Text>
      {MCP_ENDPOINT_HINT && <Text color="color.text.subtle">{MCP_ENDPOINT_HINT}</Text>}

      <Stack space="space.075">
        <Text color="color.text.subtle">Edited the requirement since approval? Analyze again to check.</Text>
        <Inline>
          <Button iconBefore="refresh" isDisabled={actions.busy !== null} onClick={actions.analyze}>
            {actions.busy === "analyze" ? "Starting…" : "Analyze again"}
          </Button>
        </Inline>
      </Stack>
    </Stack>
  );
}
