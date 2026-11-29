# Contributing to ovh-mcp

Thank you for helping this project grow. The goal is a complete, tested, honest MCP server
for OVHcloud. Contributions of every size are welcome, from fixing a typo to adding a whole
product family.

## The fastest paths

1. Something you needed was missing. Open a feature request. The server can hand you a
   prefilled issue link through its contribute_or_report tool. Paste it and submit.
2. You already built the fix. Open a pull request. See the flow below.
3. You found a bug. Open a bug report with the exact tool call and the response you got,
   with keys and secrets removed.

## Ground rules

- Test every new endpoint live, read-only where you can, and paste the real result in the PR.
- Never let a change place an order or create a billed resource in a test. Use the quote
  tools, which build a cart and read its price, and leave ordering behind the billed guard.
- Keep the guards intact. Billed calls stay off until OVH_MCP_ALLOW_BILLED=1 and still need
  confirm. Calls that interrupt a running machine need confirm too.
- Quality gate. npm run typecheck, npm run build, npm run test:offline and npm run hygiene
  must all pass with no warnings before you push.

## Pull request flow

1. Fork the repo and create a branch, for example feat/add-kubernetes-clusters.
2. Make the change. Add or update the tool, its schema, and an offline test with a mocked API.
3. Test it live against your own OVHcloud account. Paste the real result in the PR.
4. Run the gates above locally.
5. Open the PR using the template.

## Credit

Contributors are credited in docs/CREDITS.md. If you port a pattern from another open source
project, keep its attribution there too.
