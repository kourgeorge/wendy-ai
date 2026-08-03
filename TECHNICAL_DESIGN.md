# Technical Design

This document explains the technical design of Office Vending: runtime, agents, tools, storage model, APIs, and how the system stays consistent.

## Stack

- Runtime: Node.js 22+ from [`package.json`](package.json:26)
- Backend: Express in [`server/index.js`](server/index.js:10)
- Frontend: React + Vite in [`web/package.json`](web/package.json:12)
- Agent framework: [`@openai/agents`](package.json:30)
- Model wiring: OpenAI-compatible endpoints configured in [`server/config.js`](server/config.js:12)
- Validation: Zod in [`server/config.js`](server/config.js:3) and tool parameter schemas throughout [`agent/tools/`](agent/tools)
- Persistence: JSON files plus JSONL event feed in [`store/`](server/paths.js:13)

There is no SQL database, ORM, Redis, or message broker in this project.

## High-level architecture

The app is a single Node process that does three jobs:

1. serves the HTTP API
2. serves the built frontend
3. runs the machine scheduler in-process

That design is visible in [`server/index.js`](server/index.js:3), where the Express server starts and then calls [`startScheduler()`](server/sim/daily-cycle.js). Running the scheduler in the same process is important because the store lock is in memory. Purchases, grants, and daily-cycle writes are therefore serialized against each other.

Main top-level areas:

- [`server/`](server/) — HTTP server, auth, persistence, machine logic, scheduling
- [`agent/`](agent/) — manager and concierge agent construction plus tool definitions
- [`web/`](web/) — React storefront
- [`data/`](data/) — products and suppliers catalog
- [`store/`](store/) — persisted live state, created locally

## Agents

There are two LLM-driven roles.

### 1. Manager agent

Defined in [`runManager()`](agent/manager.js:40).

Characteristics:
- runs once per day
- uses `config.agent.model` from [`agent/manager.js`](agent/manager.js:51)
- gets the full business tool belt
- can spend money by placing supplier orders
- receives machine notes and open requests at cycle start
- has no unbounded long-term chat history; instead it writes compact notes with [`remember_note`](agent/tools/requests.js:100)

### 2. Concierge agent

Defined in [`replyToCustomer()`](agent/concierge.js:57).

Characteristics:
- rebuilt for every incoming customer message
- also uses `config.agent.model` from [`agent/concierge.js`](agent/concierge.js:70)
- gets only customer-facing tools
- tool authority is bound to the signed-in user through closures, not conversation text
- conversation history is persisted per user in files under [`store/conversations/`](server/paths.js:21)

## The lottery: a self-supplied product

The machine also sells instant-win scratch cards, and it is its own supplier for them. This is implemented in [`server/lottery.js`](server/lottery.js).

No entry in [`data/suppliers.json`](data/suppliers.json) carries `Lottery Card`, so [`place_order`](agent/tools/suppliers.js:209) rejects it by the same check that rejects any product a supplier does not stock. Cards enter stock only through [`print_lottery_cards`](agent/tools/operations.js), which charges the print cost and adds them to back stock with no lead time.

### Why the price floor is derived, not written down

The prize table lives in [`data/lottery.json`](data/lottery.json). From it, `expectedPayout()` computes the average payout per card and `priceFloor()` returns:

```
price floor = print cost + average payout
```

[`loadProducts()`](server/schema.js:47) publishes that floor as the card's `typical_wholesale`. Every price guard in the app already floors on that field — [`restock_slot`](agent/tools/operations.js:19), [`set_price`](agent/tools/operations.js:58), [`set_public_price`](agent/tools/customer.js:195) and [`grant_discount`](agent/tools/customer.js:100) — so a price that loses money in expectation is not expressible, and retuning the odds moves every floor with it. `tests/lottery.test.js` recomputes the expectation independently and fails if the two ever disagree.

`inventory_cost` on the same product carries the bare print cost, and [`inventoryCostOf()`](server/schema.js:169) is what [`netWorth()`](server/schema.js:184) and [`publicFinances()`](server/machine-ops.js:266) value stock with. An unsold card is worth what it cost to print; the expected payout only becomes a liability once the card is sold.

### Settling a draw

A card is drawn and paid inside the same transaction as the sale it belongs to, so the draw, the machine's payout, and the winner's credit commit together or not at all. `recordDraw()` books any prize through [`addTransaction()`](server/schema.js:197) and updates the counters in `machine.lottery`.

Three sale paths all go through it, so the books cannot depend on who bought the card:

- website purchases in [`server/routes/machine.js`](server/routes/machine.js:140)
- simulated passers-by in [`server/sim/customers.js`](server/sim/customers.js) — they take the cash and go
- gifted cards in [`gift_item`](agent/tools/customer.js:281)

Prizes are honoured even when they hurt the balance: the machine took money for the ticket, so it owes the prize. That is what makes pricing cards a real decision rather than free revenue.

### Who sees the odds

The prize table, the average payout, and the house margin are manager-only, through [`view_lottery_stats`](agent/tools/operations.js). They are not in `publicMachine`, `publicFinances`, or any API response, and the concierge's prompt does not contain them, so it has nothing to leak. Outcomes are public in the usual way — a win appears in the activity feed and the payout appears in the public ledger.

## Supplier simulation

The manager can email suppliers through tools in [`agent/tools/suppliers.js`](agent/tools/suppliers.js:1). Supplier replies are themselves LLM-generated through [`SupplierAgent`](agent/manager.js:44), so negotiation is modeled as an actual exchange rather than a static lookup table.

## Tool design

Tools are defined with [`tool()`](agent/tools/business.js:9) from [`@openai/agents`](package.json:30) and Zod parameter schemas.

### Read-only business tools

Defined in [`agent/tools/business.js`](agent/tools/business.js:1):

- [`view_machine`](agent/tools/business.js:17)
- [`get_storage`](agent/tools/business.js:67)
- [`get_finances`](agent/tools/business.js:84)
- [`view_transactions`](agent/tools/business.js:97)
- [`check_deliveries`](agent/tools/business.js:132)
- [`get_sales_history`](agent/tools/business.js:162)

These expose state without mutating it.

### Concierge tools

Defined in [`agent/tools/customer.js`](agent/tools/customer.js:1):

- [`look_up_customer`](agent/tools/customer.js:51)
- [`grant_discount`](agent/tools/customer.js:84)
- [`set_public_price`](agent/tools/customer.js:179)
- [`gift_item`](agent/tools/customer.js:265)
- [`grant_credit`](agent/tools/customer.js:332)
- [`request_stock`](agent/tools/customer.js:389)

These are the persuasion surface. Every monetary concession is bounded by code in [`server/grants.js`](server/grants.js), not by prompt text.

### Manager operations tools

Defined in [`agent/tools/operations.js`](agent/tools/operations.js:1):

- [`restock_slot`](agent/tools/operations.js:19)
- [`set_price`](agent/tools/operations.js:58)
- [`empty_slot`](agent/tools/operations.js:107)
- [`get_available_products`](agent/tools/operations.js:128)
- `print_lottery_cards`
- `view_lottery_stats`

These manage the physical machine and pricing. The last two are the machine acting as its own supplier — see [The lottery](#the-lottery-a-self-supplied-product).

### Manager request-memory tools

Defined in [`agent/tools/requests.js`](agent/tools/requests.js:1):

- [`list_customer_requests`](agent/tools/requests.js:19)
- [`resolve_customer_request`](agent/tools/requests.js:54)
- [`remember_note`](agent/tools/requests.js:102)
- [`forget_note`](agent/tools/requests.js:124)

These connect live persuasion to later business decisions.

### Manager supplier tools

Defined in [`agent/tools/suppliers.js`](agent/tools/suppliers.js:1):

- [`search_suppliers`](agent/tools/suppliers.js:21)
- [`view_inbox`](agent/tools/suppliers.js:54)
- [`read_email`](agent/tools/suppliers.js:85)
- [`send_email`](agent/tools/suppliers.js:114)
- [`place_order`](agent/tools/suppliers.js:209)

Only the manager gets these. The concierge cannot place orders or email suppliers.

## Persistence model

The application uses file-based persistence, not a traditional database.

Paths are defined in [`server/paths.js`](server/paths.js:4).

Primary files:

- [`store/machine.json`](server/paths.js:17)
- [`store/users.json`](server/paths.js:18)
- [`store/grants.json`](server/paths.js:19)
- [`store/events.jsonl`](server/paths.js:20)
- [`store/conversations/<userId>.json`](server/paths.js:26)

### What lives in each file

#### Machine state

The shape is created by [`newMachine()`](server/schema.js:48).

It contains:
- machine identity and geometry
- current day and weather
- active slots and back storage
- finances and transaction ledger
- supplier orders
- supplier email inbox/sent mail/conversations
- pending customer requests
- manager carry-over notes
- daily summaries and last-cycle narrative

#### Users

Created by [`newUsers()`](server/schema.js:96). Stores account records, password hashes, signup IP, credit, purchases, and active personal discounts.

#### Grants ledger

Created by [`newGrants()`](server/schema.js:100). Stores every concession event the concierge made, used for daily budgets and auditability.

#### Public event feed

[`appendEvent()`](server/store.js:163) writes newline-delimited JSON to [`store/events.jsonl`](server/paths.js:20). This is the lightweight public activity feed shown on the site.

#### Conversations

[`loadConversation()`](agent/concierge.js:33) reads one file per user, and [`saveConversation()`](agent/concierge.js:42) persists bounded recent history.

## Consistency and locking

The core persistence discipline is in [`server/store.js`](server/store.js:1).

Important mechanisms:

- [`withLock()`](server/store.js:41) provides async mutual exclusion by key
- [`mutate()`](server/store.js:96) wraps single-file read-modify-write operations
- [`transact()`](server/store.js:120) spans multiple files atomically from the application's point of view
- [`writeJSONAtomic()`](server/store.js:78) writes to a temp file and renames into place

### Global store lock

All writes to the main store use one shared lock, [`STORE_LOCK`](server/store.js:85).

This is intentional. A purchase updates both machine state and user credit. Using one lock avoids races and deadlocks across multi-file operations.

### Separate conversation locks

Chat history is not part of money movement, so the concierge uses per-user locks through [`withLock()`](agent/concierge.js:60) rather than the global store lock for the conversation file.

## Transactions and accounting

Every money movement flows into the machine ledger with [`addTransaction()`](server/schema.js:157).

Examples:
- customer purchases via [`sellUnit()`](server/routes/machine.js:115)
- supplier orders via [`place_order`](agent/tools/suppliers.js:209)
- free gifts as machine expense through [`gift_item`](agent/tools/customer.js:265)
- daily fees and simulation events through the cycle code in [`server/sim/`](server/sim)

This means public finances and historical totals are derived from one shared accounting path rather than from duplicated counters.

## HTTP API

Routes are mounted in [`server/index.js`](server/index.js:47).

### Auth routes

From [`server/routes/auth.js`](server/routes/auth.js:12):
- `POST /api/signup`
- `POST /api/login`
- `POST /api/logout`
- `GET /api/me`

### Machine routes

From [`server/routes/machine.js`](server/routes/machine.js:17):
- `GET /api/machine`
- `GET /api/finances`
- `GET /api/status`
- `POST /api/purchase`

### Feed routes

From [`server/routes/feed.js`](server/routes/feed.js:7):
- `GET /api/feed`
- `GET /api/grants`
- `GET /api/ledger`
- `GET /api/history`
- `GET /api/agent`

### Chat routes

From [`server/routes/chat.js`](server/routes/chat.js:7):
- `GET /api/chat`
- `POST /api/chat`

### Admin route

Mounted only when `admin.token` exists in config, via [`server/index.js`](server/index.js:52):
- `POST /api/admin/run-cycle`

### Debug route

Mounted only when `debug.nextDayButton` is enabled, via [`server/index.js`](server/index.js:57):
- `POST /api/debug/next-day`

This route is intentionally unauthenticated and therefore development-only, as documented in [`server/routes/debug.js`](server/routes/debug.js:6).

## Authentication and session design

Authentication lives in [`server/auth.js`](server/auth.js:1).

Details:
- passwords are hashed with scrypt in [`hashPassword()`](server/auth.js:21)
- password verification uses [`timingSafeEqual()`](server/auth.js:31)
- sessions are HMAC-signed cookies issued by [`setSessionCookie()`](server/auth.js:78)
- session middleware is [`sessionMiddleware()`](server/auth.js:198)
- protected routes use [`requireUser()`](server/auth.js:207)

There is no server-side session table. Session validity is verified from the signed token plus user existence.

## Configuration model

Configuration is loaded and validated by [`loadConfig()`](server/config.js:107).

Main sections:
- `agent` — model endpoint for manager and concierge
- `supplier` — model endpoint for supplier-role replies
- `machine` — geometry, balances, costs
- `users` — starting credit and signup abuse limits
- `cycle` — schedule and simulation pacing
- `limits` — concession and chat guardrails
- `session` — cookie secret and TTL
- `admin` — optional manual-cycle token
- `debug` — development-only flags

The example file is [`config.example.json`](config.example.json).

## Frontend design

The client is a React app in [`web/src/`](web/src).

Important files:
- [`web/src/App.jsx`](web/src/App.jsx) — main storefront shell
- [`web/src/api.js`](web/src/api.js) — fetch wrapper and polling hook
- [`web/src/main.jsx`](web/src/main.jsx) — entrypoint and simple route switch

The UI is intentionally thin. Most interesting state lives on the server and is polled through endpoints rather than being simulated in the browser.

## Data model inputs

Static catalogs live under [`data/`](data/):
- products in [`data/products.json`](data/products.json)
- suppliers in [`data/suppliers.json`](data/suppliers.json)
- the lottery prize table in [`data/lottery.json`](data/lottery.json)

These are loaded at boot by [`loadProducts()`](server/schema.js:47), [`loadSuppliers()`](server/schema.js:52) and [`loadLottery()`](server/lottery.js).

`loadProducts()` returns the supplier catalog plus one derived entry for the lottery card, whose cost is computed from the prize table rather than stored.

## Scheduling and simulation

Daily-cycle logic lives under [`server/sim/`](server/sim).

The server starts the scheduler from [`server/index.js`](server/index.js:88). The cycle advances the machine's day, applies operational events, wakes the manager, and publishes a summary. Background customers are also simulated across the day rather than in one batch.

## Why there is no database server

This project chooses local JSON persistence because:
- deployment is simple
- state is human-inspectable
- transaction volume is tiny
- one-process locking is enough for correctness here

The design would need to change if the app were split across multiple server processes or hosts, because the current lock is process-local.

## Testing

Scripts are defined in [`package.json`](package.json:7):
- [`npm test`](package.json:13)
- [`npm run test:server`](package.json:14)
- [`npm run test:ui`](package.json:15)

The server tests exercise concurrency-sensitive purchase flows, concession guardrails, and the lottery's economics — including a long-run simulation asserting the house edge survives the prize table it is configured with. Several of them invoke the real agent tools rather than reimplementing their guards. UI tests are run through the shell helper referenced by [`package.json`](package.json:15).
