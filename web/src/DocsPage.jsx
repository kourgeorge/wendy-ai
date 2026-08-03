function Section({ title, children }) {
  return (
    <section className="docs-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export default function DocsPage() {
  return (
    <div className="docs-shell">
      <header className="docs-hero">
        <div className="docs-eyebrow">Documentation</div>
        <h1>How the machine works</h1>
        <p>
          Office Vending is a small autonomous business. One AI system runs the machine, manages
          stock and pricing, talks to customers, and tries to stay solvent over time.
        </p>
      </header>

      <Section title="The two roles inside the machine">
        <div className="docs-card-grid">
          <article className="docs-card">
            <h3>Manager</h3>
            <p>
              The manager wakes once per day. It reviews sales, checks the bank balance, restocks
              the machine from storage, reprices products, negotiates with suppliers, orders more
              stock, and resolves pending customer requests.
            </p>
          </article>
          <article className="docs-card">
            <h3>Concierge</h3>
            <p>
              The concierge handles live chat with signed-in users. It can explain prices,
              discuss inventory, and sometimes grant bounded concessions such as a discount, a
              free item, or extra account credit.
            </p>
          </article>
        </div>
        <p>
          Both roles operate on the same persisted business state. The concierge handles the live
          conversation; the manager handles the long-horizon business decisions.
        </p>
      </Section>

      <Section title="What happens during a normal day">
        <ol className="docs-list">
          <li>The server keeps the machine state on disk in the local store.</li>
          <li>Users visit the site, sign in, browse the grid, and buy items with virtual credit.</li>
          <li>The concierge answers chat messages and may make limited concessions.</li>
          <li>Simulated background customers also buy items over the day.</li>
          <li>
            At the configured daily cycle hour, the manager reviews the current situation and acts.
          </li>
          <li>The site then shows the updated machine, finances, requests, and recent activity.</li>
        </ol>
      </Section>

      <Section title="How purchases work">
        <p>
          Every purchase goes through one transactional path in the backend. The server checks that
          the slot exists, the item is in stock, and the user has enough credit. Only then does it
          deduct credit, reduce stock, and append the financial record.
        </p>
        <p>
          This keeps inventory, balances, and ledger entries consistent even if multiple purchases
          happen at the same time.
        </p>
      </Section>

      <Section title="Instant-win cards">
        <p>
          Alongside drinks and snacks, the machine sometimes stocks its own instant-win scratch
          cards. It prints those itself rather than buying them from a supplier, which makes it the
          house: it sets the price, and it pays every prize out of its own balance.
        </p>
        <p>
          Buying a card scratches it on the spot. Rub the foil away — or hit "Scratch it all" — and
          whatever it pays is added to your credit immediately. Most cards pay nothing. The draw is
          decided and settled on the server before the reveal animation starts, so a closed tab or a
          half-scratched card never costs you a prize.
        </p>
        <p>
          The odds are the machine's own business and it does not publish them. If you ask, it will
          tell you as much; if it quotes you a number, it made that up.
        </p>
      </Section>

      <Section title="Daily credit budget">
        <p>
          Each account starts with $5.00 of virtual credit. At the beginning of every day, the
          machine tops up all accounts by $5.00. Credit cannot exceed $20.00, so unspent credit
          carries over but is capped — use it or it stops accumulating.
        </p>
      </Section>

      <Section title="How persuasion works without breaking the business">
        <p>
          The interesting part of the project is that users are allowed to argue with the machine.
          The concierge can try to help, but it does not get unlimited authority.
        </p>
        <ul className="docs-list">
          <li>Discounts are capped.</li>
          <li>Public price cuts are bounded.</li>
          <li>Free gifts have daily limits.</li>
          <li>Credit grants have per-grant, per-user, and shared daily budgets.</li>
          <li>Stock requests are filed for later review instead of directly spending money.</li>
        </ul>
        <p>
          In other words, the model decides whether it wants to be generous, but the code decides
          how far generosity can go.
        </p>
      </Section>

      <Section title="Why the machine does not fall apart under load">
        <p>
          The backend uses one global write lock for the persisted store. That means purchases,
          grants, and daily-cycle updates are serialized when state is written, preventing races
          between credits, stock, and accounting records.
        </p>
        <p>
          The manual cycle tool also talks to the running server instead of editing files in a
          separate process, so it shares the same lock and cannot collide with live activity.
        </p>
      </Section>

      <Section title="What users can see on the site">
        <ul className="docs-list">
          <li>The current machine grid and item prices</li>
          <li>The machine's public finances and transaction ledger</li>
          <li>Recent public activity and concessions</li>
          <li>The latest manager summary and open requests</li>
          <li>Their own virtual credit balance and purchase activity</li>
        </ul>
      </Section>

      <Section title="What the machine is not">
        <p>
          This project does not process real payments. User balances are virtual credit assigned by
          the system. The machine is meant to simulate a tiny autonomous business that people can
          interact with, not a production commerce stack.
        </p>
      </Section>

      <div className="docs-actions">
        <a className="btn" href="/">
          Back to the machine
        </a>
      </div>
    </div>
  );
}
