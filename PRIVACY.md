# Fork privacy policy

Last updated: 2026-12-20

Fork is a Jira app built on Atlassian Forge. It runs entirely on Atlassian's platform. It has no server of its own and sends no data anywhere else.

## What Fork reads

- The summary and description of the Jira issue you analyze, and of up to five issues linked to it. Fork reads them with the permissions of the person who clicks Analyze.

## What Fork stores

Fork stores the following in Forge hosted storage, inside your Atlassian site's app installation:

- The readings, examples and questions computed for an issue, including short quotes from the issue text they are based on.
- Review data: which Atlassian account took each seat, the answers given, who settled a disagreement and their note, who approved the contract, and when.
- The approved behaviour contract for an issue.

The only personal data stored is Atlassian account ids. Fork does not store names, email addresses or profile pictures; Jira displays those from the account id.

## AI processing

When you analyze an issue, its text is sent to a Claude model hosted by Atlassian through Forge LLMs. It is not sent to any other provider. A site admin can turn this access off under Connected apps; the bundled samples keep working without it.

## Who can see the data

- Anyone who can see the issue in Jira can see Fork's panel for it.
- Answers in a review stay hidden from other people until the review is revealed.
- The Rovo agent and MCP tools return a contract only to a user who can open the issue in Jira. External MCP clients get access only after a site admin enables it and the user consents.

## Retention and deletion

Data stays until the app is uninstalled. Atlassian deletes an uninstalled app's hosted storage under its own data lifecycle (see Atlassian's Forge hosted storage documentation). To have data removed sooner, open an issue at the address below.

## Contact

https://github.com/BashaarJavaid/Fork/issues
