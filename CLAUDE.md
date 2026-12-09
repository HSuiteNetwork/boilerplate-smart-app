@AGENTS.md

## Claude Code extras

`AGENTS.md` above is the whole briefing: what the repo is, how to run it, how to go live on
testnet, the invariants and the docs index. This file only adds what is specific to Claude Code.

### Skills — `.claude/skills/`

Each skill is a checklist that links to the `docs/ai/` page holding the facts.

| Skill | Use it when |
|---|---|
| `run-and-verify` | "run it", "start the apps", or checking that any change actually works |
| `deploy-testnet` | "get it on testnet", "deploy", "ship a new version" (wallet → faucet → subscribe → deploy) |
| `add-feature` | Adding a backend endpoint or module |
| `add-widget` | Adding your app, a tab, or a hosted widget to the dapp |
| `add-agent` | Adding a Smart-Agent (a rule-gated autonomous worker) |
| `package-for-wallet` | Making your app ready to hand off into the HSuite wallet |
| `slim-down` | Removing the chain-ops plane |

### Preview servers

`.claude/launch.json` defines both dev servers (`smart-app` on 3005, `ionic-dapp` on 8105).
