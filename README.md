# Fork

Fork is a Jira app that finds where people would read the same requirement differently, before anyone builds it. It turns each difference into a concrete example ("day 0, premium customer, discounted purchase: approve or reject?") that Product, Engineering and QA answer without seeing each other's answers. The agreed answers become an approved behaviour contract that coding agents can fetch through the Rovo agent or MCP.

**How it differs from "AI reviews your ticket".** A language model only proposes the plausible readings of the text, written as small typed rules. Code then builds a grid of test scenarios (every choice and yes/no value, and for numbers the values at and next to each limit the text names), finds where the readings give different outcomes, and picks a small set of examples that tells them apart. People answer those examples blind, and the reveal shows where they disagree. The model never decides what the requirement means; your team does, and the record is a list of examples, not a paragraph of advice.

Built on Atlassian Forge, for Jira only: a UI Kit issue panel, Forge LLMs, Forge key-value storage, four Forge actions shared by a `rovo:agent` and a `rovo:mcp` module.

## Judge it in ten minutes

### 1. Install

1. Open the install link: **[Install Fork on your Jira site](https://developer.atlassian.com/console/install/205f1b7b-4fb1-4664-a6a8-daeffbbed776?signature=AYABePwUIWBbhrAi88ILNhWtLrsAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBaynK8xQil3gC6xKAJ0IlUQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJDUxh2jPCBahLrysAIBEIA7TU%2BdFeGy%2By3jOYHMBSGh3qQuNcecatXlK5INHAD2iSWxl%2BKb4O2k2M6w0YkwDF0ar12AUK8OoStpDYAAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFMToyRz%2BqQVOpXGuhF3IKEAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMDgtqtpGSeSgYcOZOAgEQgDvxxwkvz0e9zdr5qrA1wdeAwlYiyGRcEyQlbd18kVDWCYZmX2TE6R5%2BcRkjp2mUhRBwzazq4jw%2FV%2FTpFgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAT037AVS8E2XVvhK2jakXxsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAy94uCIS%2FZB%2FZ4impcCARCAO%2BvrNCttVW%2F9u%2BJrSuOmtAIeHSuYjFx8Nf6wxluHGtXbbP8df6p4FzNXH5amPRHCSiwVEo9WBltFS0pyAgAAAAAMAAAQAAAAAAAAAAAAAAAAAORHJYcKw5h9QwRM1j0sCNX%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLIxv5wfL9v%2BEuZkKDNPKXwK8OKZ3TSVZMhcfEDQzuN7z%2Bal8Vp%2BYeYb04ccfGT4%2Be%2FblVGbDx%2BfDHWjQLtk8HztyQ%3D&product=jira)**
2. You need to be a site admin. Pick your site and click **Get app**. The page lists three permissions: "View Jira issue data", "Create and manage issues", "App Storage scope". Installing took about a minute for us, with little progress shown.

### 2. Create the sample and analyze it (no model call)

1. Open any issue in a Jira project. Under the issue title, click the **Fork** app button to open the panel. If the panel shows **Allow access**, click it and accept: this one-time consent lets Fork read issues as you.
2. Click **Create sample: Refund window**. A green box says "Created KEY". Click **Open KEY**.
3. In the new issue's Fork panel, click **Analyze this requirement**. The three samples (Refund window, Free shipping, Account lockout) ship with a saved analysis, so this needs no model call and works even if AI access is off. The panel shows "4 ways to read this requirement", a card per reading (A to D) with the words it rests on, and "Fork checked 32 scenarios. The readings give different outcomes in 11 of them. Fork chose 3 questions that tell the readings apart."

### 3. Answer, reveal, approve

1. Under "Ask your team", click **Solo review** (one person answering as each role; **With my team** gives each account one seat).
2. You are answering as Product. Pick, then click **Submit Product's answers**:
   - Question 1 "Days since purchase 0, premium customer: yes, discounted purchase: yes" → **approve**
   - Question 2 "Days since purchase 0, premium customer: no, discounted purchase: yes" → **reject**
   - Question 3 "Days since purchase 30, premium customer: no, discounted purchase: no" → **approve**
3. Fork moves you to Engineering, then QA. Give the same three answers each time and submit. Your own answers stay hidden until the reveal.
4. "All three seats are in. Anyone can reveal the answers." Click **Reveal answers**. The headline reads **"Agreed on 3 of 3"**, with "Your answers match reading C." and how many questions each other reading would have answered differently.
5. Click **Approve as the behaviour contract**. The "Behaviour contract" section lists the three examples and says "Reading C gives the approved outcome on every example."
6. Click **Export as Gherkin**: one scenario per example.

To see a disagreement, start again on another sample and answer differently as different seats: the reveal marks each question where seats differ, and **Settle the disagreements** asks for the agreed outcome and a note before you can approve.

### 4. Replay: what would a new requirement change? (one model call)

1. Create a new issue, for example summary "Discount rule change", description `All discounted transactions are excluded, including premium memberships.`
2. In that issue, **Link issue** → "relates to" → the sample issue from step 2.
3. Open the new issue's Fork panel. At the top: "Approved behaviour of KEY". Click **Check against the approved behaviour of KEY**.
4. After a short wait: "Checked against the approved behaviour of KEY", **"1 of 3 approved examples would change. 2 stay the same."**, and one card: "Days since purchase 0, premium customer: yes, discounted purchase: yes: was approve, now reject".

This step calls the model, so it needs "Access to Atlassian-hosted AI models" on (see step 6) and fails with a plain message if the hourly budget is used up.

### 5. Ask the Rovo agent (sites with Rovo)

1. Click **Ask Rovo** in the top bar, open the agent list and choose **Fork**.
2. Ask: `What does the approved behaviour contract for KEY say?` (use the sample's key). The agent calls `get_behavior_contract` and quotes the approved examples. It never states behaviour that is not in an approved contract.

A site without Rovo still gets the whole panel flow and the MCP tools.

### 6. Connect a coding agent over MCP

1. As a site admin, go to admin.atlassian.com → your organisation → **Apps** → **Sites** → your site → **Connected apps** → **Fork** → **Details**.
2. Under **TOOLS**, turn on **"Expose tools to MCP-compatible apps"**. It then shows "Enabled" and a **Disable tools** button. Until this is on, the consent screen's site list is empty.
   The same page has **"Access to Atlassian-hosted AI models"** (under AI MODELS). If it is off, real analyses and Replay fail, but the samples still work.
3. In Claude Code:
   ```
   claude mcp add --transport http fork https://mcp.atlassian.com/forge/205f1b7b-4fb1-4664-a6a8-daeffbbed776
   ```
   Run `claude`, type `/mcp` → **fork** → **Authenticate**, pick your site in the browser, click **Accept**.
4. Ask: `Call Fork's get_behavior_contract with issueKey KEY`. You get the vocabulary and the three approved examples as JSON. [`skill.md`](skill.md) tells a coding agent when to call which tool.

## Agent and MCP tools

The same four actions serve the Rovo agent and the MCP endpoint. Each takes primitive inputs, runs with the calling user's permissions, and returns a JSON string with an `error` and `hint` instead of failing when the user cannot see the issue.

| Tool | Input | Returns |
|---|---|---|
| `get_behavior_contract` | `issueKey` | The approved examples (plain words, raw values, outcome, note), the vocabulary, approval time, and `textChanged` if the ticket changed since |
| `get_unresolved_examples` | `issueKey` | Questions not yet settled, each with every reading's outcome, and the review status. Team answers are never shown before the reveal |
| `get_approved_test_cases` | `issueKey` | The contract as Gherkin, one scenario per example |
| `compare_behavior` | `issueKey`, `otherIssueKey` | Which approved examples of `issueKey` change under the linked `otherIssueKey`. Reads a check run in the panel; never calls the model |

## How it works

1. **Read.** The panel reads the issue's summary and description, and those of up to five linked issues, as the person who clicked Analyze.
2. **Propose.** A Claude model through Forge LLMs returns one shared vocabulary (bounded inputs: choices, yes/no, whole numbers with named boundaries; two to four outcomes) and two to six readings as typed rules, through a forced tool call. A validator rejects anything malformed; one retry with the errors, then a plain failure. Text with no condition-to-outcome rule gets "Fork cannot model this requirement" with the reason.
3. **Compute.** Pure code builds the scenario grid (all combinations of the test values: every choice, yes and no, and for whole numbers the range ends plus each named limit and its neighbours), evaluates every reading on each, and picks questions greedily: each next question separates the most pairs of readings still unseparated, up to eight. This gives a small set, not a proven minimum, and a difference that only shows between test values would be missed.
4. **Answer blind, reveal, settle.** Seats are tied to Atlassian account ids from the request context, never the payload. No resolver returns another person's answers before the reveal.
5. **Contract.** The approved examples and the vocabulary are stored per issue. If the issue text changes, the contract is flagged after the next analysis.
6. **Replay.** For a linked issue, the model rewrites the new requirement as one reading in the contract's exact vocabulary, and code re-evaluates every approved example against it.

Every model result is cached by a hash of its input, so reopening a panel never calls the model again.

| Path | What lives there |
|---|---|
| `src/core/` | The rule language, validator, evaluation, example selection, contract. Pure: no Forge, network or storage imports |
| `src/llm/` | Forge LLMs client, prompt and tool schema |
| `src/extract/` | Reading sources, the analysis queue consumer, cache, bundled samples, Replay |
| `src/store/` | Sessions, seats, votes, contracts on Forge key-value storage |
| `src/resolvers/` | The panel's backend calls |
| `src/frontend/` | The UI Kit panel |
| `src/tools/` | The four agent and MCP actions |

## Evaluation

One run on 2026-12-21 against ten rule-like requirement texts we did not write (public policy pages and public GitHub issues: returns, refunds, sick pay, leave, travel allowances, trials, billing, promotions), each pasted into a Jira issue and analyzed once with the deployed app.

| Measure | Result |
|---|---|
| Texts that produced a validated model | 10 of 10 |
| Valid on the first model answer | 9 of 10 (the other passed on the one retry) |
| Readings proposed per text | 2 to 4 |
| Scenarios checked per text | 4 to 3,000 |
| Questions chosen per text | 1 or 2 |
| Time from click to result | median 22.7 s, fastest 14.0 s, slowest 32.6 s |

Three texts with no rule in them (a colour change, a performance target, a one-line "better UX") were run separately; all three got "Fork cannot model this requirement".

This is a small sample, run once. "Validated" means the model's answer passed Fork's checks and the readings really do give different outcomes; it does not by itself mean every reading is one a careful person would hold.

## Limits

- Fork models rule-like requirements only: an outcome decided by conditions (eligibility, limits, day counts, approvals, pricing tiers). Anything else gets "Fork cannot model this requirement" with the reason; Fork does not invent rules to fill the panel.
- Team review is one seat per account (three seats: Product, Engineering, QA). One person trying Fork alone uses Solo review.
- An edit to the issue is noticed only after someone analyzes it again.
- Analyses share an hourly model budget across all installs. When it is used up, a new analysis fails with a message to try after the hour; the samples always work.
- A reading's wording can paraphrase a linked issue, although direct quotes from linked issues are hidden from people who cannot open them.
- Replay was verified on one pair of requirements.
- Fork exports tests as Gherkin; it does not run them against code.

## Development

Node 24 is required (the Forge CLI rejects Node 23).

```
npm install
npm test              # node --test over src/**/*.test.ts
npm run typecheck     # tsc --noEmit
forge lint
forge deploy --non-interactive -e development
forge install -p Jira -e development --site <your-site>.atlassian.net --confirm-scopes --non-interactive   # add --upgrade after a scope change
forge logs -e development
```

Scopes: `storage:app`, `read:jira-work`, `write:jira-work` (the last only to create the sample issues).

## Privacy and support

- Privacy policy: [PRIVACY.md](PRIVACY.md). Fork runs entirely on Atlassian's platform, has no server of its own, and stores only Atlassian account ids as personal data.
- Support and bug reports: [github.com/BashaarJavaid/Fork/issues](https://github.com/BashaarJavaid/Fork/issues)

## Licence

[MIT](LICENSE)
