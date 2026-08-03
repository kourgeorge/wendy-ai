# Office Vending

A single vending machine run by an AI agent.

The agent manages the business end to end: it restocks, sets prices, pays the daily operating fee, responds to customer requests, and chats with users who try to negotiate for discounts, gifts, or account credit. Real users can sign up, spend virtual credit, buy items from the machine, and argue with the concierge in real time.

The core design rule is simple:

> The agent decides whether. The code decides how much.

Concessions are not trusted to the model. Hard limits are enforced in [`server/grants.js`](server/grants.js) and configured through [`config.json`](config.example.json), so the concierge can be persuaded, but it cannot empty the machine beyond the budgets the code allows.

## What the app does

- Serves a public web storefront from [`web/`](web/)
- Lets users sign up, sign in, and receive starting virtual credit
- Shows the live machine grid, prices, finances, activity feed, ledger, and manager state
- Lets signed-in users purchase stocked items
- Lets signed-in users chat with the concierge agent to ask for:
  - discounts
  - gifts
  - extra credit
  - future stock requests
- Runs a daily management cycle where the manager agent reviews the business and acts
- Simulates background customer demand between cycles so the machine changes over time
- Sells its own instant-win lottery cards, printed in-house and revealed with a scratch-off card

## Architecture

There are two agent roles sharing the same business state:

- [`agent/manager.js`](agent/manager.js): the once-per-day operator that reviews performance, reprices, restocks, negotiates with suppliers, orders inventory, and resolves open requests
- [`agent/concierge.js`](agent/concierge.js): the live conversational agent that talks to customers and can make bounded concessions

The backend in [`server/`](server/) owns the persisted store, locking, HTTP API, scheduling, and business rules. The frontend in [`web/`](web/) is a Vite + React storefront.

Important backend pieces:

- [`server/store.js`](server/store.js): atomic multi-file transactions behind one global write lock
- [`server/machine-ops.js`](server/machine-ops.js): the sale path and public machine/finance shaping
- [`server/grants.js`](server/grants.js): discount, gift, credit, and public-price guardrails
- [`server/lottery.js`](server/lottery.js): the self-supplied lottery card, its prize table, and the derived price floor
- [`server/sim/daily-cycle.js`](server/sim/daily-cycle.js): scheduler and daily cycle execution
- [`server/routes/`](server/routes/): auth, machine, feed, chat, and admin HTTP routes

## Guardrails

The dangerous part of the project is deliberate: users can try to socially engineer the machine.

The safety model is implemented in code, not prompt wording:

- discounts are capped
- public price changes are bounded
- gifts have daily limits
- credit grants have per-grant, per-user, and daily shared budgets
- stock requests are queued rather than directly purchased
- lottery cards cannot be priced below what they cost the machine, where "cost" is the print cost plus the average payout derived from the prize table — so no pricing decision, however it was argued for, can make the lottery lose money in expectation

The concierge also cannot act on behalf of arbitrary users: the acting user comes from the signed session, and concession tools do not accept a free-form target user id.

## Running locally

Requirements:

- Node.js 22+
- a populated [`config.json`](config.example.json) copied from [`config.example.json`](config.example.json)

Setup:

```bash
cp config.example.json config.json
# edit config.json and provide model credentials plus a strong session secret
npm run setup
```

Start the server:

```bash
npm start
```

The API and built storefront are served by [`server/index.js`](server/index.js) on port `3002` by default.

For frontend development with hot reload:

```bash
npm run dev
```

That runs the API plus the Vite dev server for [`web/`](web/).

## Manual daily cycle

The machine runs its management cycle on the schedule in config, but you can trigger one manually through the admin route.

Add `admin.token` to [`config.json`](config.example.json), start the server, then run:

```bash
npm run cycle
npm run cycle -- force
```

[`scripts/run-cycle.js`](scripts/run-cycle.js) calls the running server on localhost so the cycle shares the same in-process store lock as purchases and chat activity.

## Deploy / undeploy scripts

There are simple scripts for local deployment:

```bash
./scripts/deploy.sh
./scripts/undeploy.sh
```

[`scripts/deploy.sh`](scripts/deploy.sh) installs dependencies, builds the storefront, and starts the server in the background. [`scripts/undeploy.sh`](scripts/undeploy.sh) stops it while preserving the state in `store/`.

## Tests

Run:

```bash
npm test
```

The test suite lives in [`tests/`](tests/) and covers core flows such as purchases and guardrail enforcement.

## Configuration

Use [`config.example.json`](config.example.json) as the template.

Main sections:

- `agent`: model configuration for the machine itself
- `supplier`: model configuration for supplier-role responses
- `machine`: machine dimensions, starting balance, operating costs, and thresholds
- `users`: signup credit and account creation limits
- `cycle`: scheduler timing and simulation settings
- `limits`: all concession and chat guardrails
- `session`: cookie signing secret and TTL
- `admin`: optional token enabling the manual cycle endpoint

Do not commit real credentials. Keep secrets in your local [`config.json`](config.example.json), which is intended to stay gitignored.

## Project layout

```text
agent/    AI roles and tool surfaces
server/   API, persistence, scheduler, auth, and business rules
web/      React storefront
scripts/  deploy and manual-cycle helpers
data/     products, suppliers, and prompts
tests/    automated tests
store/    live state, created locally and gitignored
```

## Note

[`future.md`](future.md) contains ideas for expanding the machine into a broader internal marketplace for services as well as products.