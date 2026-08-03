/**
 * Does the storefront actually render?
 *
 * A build succeeding only proves the modules parse. This renders the machine and
 * the face to static markup for every mood state, which catches the failures a
 * green build hides: a crash on an edge-case prop, an empty machine with no rows,
 * a mood state with no matching mouth path.
 *
 * Bundled through esbuild by tests/render.js, because these are JSX.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import Face from '../web/src/components/Face.jsx';
import VendingMachine from '../web/src/components/VendingMachine.jsx';
import ScratchCard from '../web/src/components/ScratchCard.jsx';

const STATES = ['thriving', 'content', 'worried', 'struggling', 'critical'];

function mood(state, score = 50) {
  return { state, score, label: state, reasons: ['a reason'], parts: {} };
}

function machine({ slots = [], rows = 4, columns = 3 } = {}) {
  return {
    name: 'Office Vending',
    location: '123 Market St',
    rows,
    columns,
    slot_capacity: 10,
    day: 3,
    weather: 'sunny',
    units_sold: 12,
    slots,
  };
}

function slot(row, column, product, category, extra = {}) {
  return {
    row,
    column,
    empty: false,
    product,
    category,
    quantity: 5,
    capacity: 10,
    list_price: 1.5,
    your_price: 1.5,
    discount_percent: null,
    typical_retail: 1.5,
    ...extra,
  };
}

describe('face', () => {
  test('every mood state renders a mouth, two eyes, and a glow colour', () => {
    for (const state of STATES) {
      const html = renderToStaticMarkup(<Face mood={mood(state)} />);

      assert.match(html, new RegExp(`face-${state}`), `${state}: missing state class`);
      assert.ok(html.includes('<path'), `${state}: no mouth path rendered`);
      assert.match(html, /--glow:#[0-9a-f]{6}/i, `${state}: no glow colour set`);

      // Two eyes, however they are drawn for this state.
      const circles = (html.match(/<circle/g) ?? []).length;
      const paths = (html.match(/<path/g) ?? []).length;
      assert.ok(circles + paths >= 3, `${state}: face looks too sparse`);
    }
  });

  test('the sad states are visibly different from the happy ones', () => {
    const happy = renderToStaticMarkup(<Face mood={mood('thriving')} />);
    const sad = renderToStaticMarkup(<Face mood={mood('critical')} />);

    assert.notEqual(happy, sad, 'thriving and critical must not render identically');
    assert.ok(sad.includes('tear'), 'the critical face should have a tear');
    assert.ok(!happy.includes('tear'), 'the thriving face should not');
  });

  test('a missing mood does not crash the face', () => {
    const html = renderToStaticMarkup(<Face mood={undefined} />);
    assert.match(html, /face-content/, 'it should fall back to a neutral face');
  });
});

describe('vending machine', () => {
  const finances = { balance: 412.5 };

  test('the cabinet renders all its parts', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({
          slots: [slot(1, 1, 'Coca-Cola', 'beverage'), slot(2, 1, 'Chips', 'snack')],
        })}
        mood={mood('content')}
        finances={finances}
        user={{ id: 1, username: 'alice', credit: 20 }}
      />
    );

    for (const part of [
      'vm-marquee', // brand plate + till readout
      'vm-case', // the glass display case
      'led-strip', // neon tubes down each side
      'scanlines',
      'vm-glare',
      'vm-shelf', // shelves
      'vm-shelf-edge',
      'pickup-bin', // delivery bin
      'vm-panel', // control panel
      'vm-faceplate',
      'face', // the face itself
      'terminal', // CRT readout
      'term-line',
    ]) {
      assert.ok(html.includes(part), `missing ${part}`);
    }

    assert.ok(html.includes('Office Vending'), 'brand name should be on the marquee');
    assert.ok(html.includes('$412.50'), 'the till reading should show the balance');
  });

  test('a full grid of cells is rendered even when most slots are empty', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({ slots: [slot(1, 1, 'Coca-Cola', 'beverage')] })}
        mood={mood('worried')}
        finances={finances}
        user={null}
      />
    );

    // 4 rows x 3 columns = 12 cells, one filled and eleven empty coils.
    const cells = (html.match(/class="vm-cell[" ]/g) ?? []).length;
    assert.equal(cells, 12, `expected 12 slot cells, got ${cells}`);
    assert.equal((html.match(/vm-coil/g) ?? []).length, 11, 'empty slots show a bare coil');
  });

  test('every product shows its own icon and its own colour', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({
          slots: [
            slot(1, 1, 'Coca-Cola', 'beverage'),
            slot(1, 2, 'Chips', 'snack'),
            slot(2, 1, 'Lottery Card', 'lottery'),
          ],
        })}
        mood={mood('content')}
        finances={finances}
        user={null}
      />
    );

    assert.ok(html.includes('🥤'), 'a cola should show as a drink');
    assert.ok(html.includes('🥔'), 'chips should show as a potato, not a drink');
    assert.ok(html.includes('🎟️'), 'a lottery card should show as a ticket');
    // Each product gets its own colour, not a shared default.
    assert.ok(html.includes('--item:#d1332e'), "Coca-Cola should be its own red");
    assert.ok(html.includes('--item:#f5c542'), 'a card should be gold, not snack brown');
    // The icon needs a text label of its own, since an emoji reads as nothing.
    assert.ok(html.includes('aria-label="Coca-Cola"'), 'the icon should name itself');
  });

  test('a lane shows one floating item however deep the stock is', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({ slots: [slot(1, 1, 'Pepsi', 'beverage', { quantity: 9 })] })}
        mood={mood('content')}
        finances={finances}
        user={null}
      />
    );
    // One product on display; the depth is stated in words rather than drawn.
    assert.equal((html.match(/class="item /g) ?? []).length, 1, 'nine units still show one item');
    assert.ok(html.includes('9 LEFT'), 'the real count is stated instead');
  });

  test('a discounted slot is flagged with the original price struck through', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({
          slots: [
            slot(1, 1, 'Coca-Cola', 'beverage', { your_price: 1.05, discount_percent: 30 }),
          ],
        })}
        mood={mood('content')}
        finances={finances}
        user={{ id: 1, username: 'alice', credit: 20 }}
      />
    );

    assert.ok(html.includes('vm-deal'), 'the discount badge should show');
    assert.ok(html.includes('30%'), 'and state the percentage');
    assert.ok(html.includes('$1.50'), 'with the list price struck through');
    assert.ok(html.includes('$1.05'), 'and the price actually charged');
  });

  test('an empty machine renders without crashing', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({ slots: [] })}
        mood={mood('critical')}
        finances={{ balance: 3 }}
        user={null}
      />
    );
    assert.equal((html.match(/vm-coil/g) ?? []).length, 12, 'all twelve slots show as empty');
    assert.ok(html.includes('tear'), 'and the face is miserable about it');
  });

  test('a machine that has not loaded yet shows a placeholder, not a broken cabinet', () => {
    const html = renderToStaticMarkup(<VendingMachine machine={null} mood={null} user={null} />);
    assert.ok(html.includes('Waking the machine'), 'should show a loading state');
    assert.ok(!html.includes('vm-case'), 'and not a half-built cabinet');
  });

  test('the copy tells a signed-out visitor that buying keeps it alive', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({ slots: [slot(1, 1, 'Gum', 'snack')] })}
        mood={mood('content')}
        finances={finances}
        user={null}
      />
    );
    assert.match(html, /keeps it running/i);
  });

  test('the full product name is shown, not just the icon', () => {
    // The icon is a decoration; the shelf label is what identifies the product.
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({ slots: [slot(1, 1, 'Mountain Dew', 'beverage')] })}
        mood={mood('content')}
        finances={finances}
        user={null}
      />
    );
    assert.ok(html.includes('Mountain Dew'), 'the shelf should name the product');
    assert.ok(html.includes('🏔️'), 'and the lane carries its icon');
  });

  test('a lottery slot is bought like anything else, but says what it is', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({ slots: [slot(1, 1, 'Lottery Card', 'lottery', { your_price: 1.5 })] })}
        mood={mood('content')}
        finances={finances}
        user={{ id: 1, username: 'alice', credit: 20 }}
      />
    );

    assert.ok(html.includes('Lottery Card'), 'the shelf names it');
    assert.ok(html.includes('$1.50'), 'and prices it');
    // The odds are the house's business; nothing here may hint at them.
    assert.ok(!/\d+\s*%\s*(chance|odds)/i.test(html), 'no odds on the storefront');
  });

  test('the talk button is wired to the drawer', () => {
    const html = renderToStaticMarkup(
      <VendingMachine
        machine={machine({ slots: [] })}
        mood={mood('content')}
        finances={finances}
        user={null}
        onTalk={() => {}}
      />
    );
    assert.match(html, /Talk to it/i, 'the control panel offers a way into the chat');
  });
});

describe('scratch card', () => {
  function card(extra = {}) {
    return {
      serial: 42,
      tier: 'medium',
      payout: 2,
      label: '$2.00',
      flavour: "That's a drink and change.",
      won: true,
      ...extra,
    };
  }

  test('a fresh card arrives covered, with a way to reveal it', () => {
    const html = renderToStaticMarkup(<ScratchCard card={card()} machineName="Wendy" />);

    assert.ok(html.includes('scratch-card'), 'the card body renders');
    assert.ok(html.includes('scratch-foil'), 'with foil over it to scratch off');
    assert.ok(html.includes('CARD #42'), 'and its serial number');
    // The apostrophe comes back HTML-escaped, so match it as rendered.
    assert.match(html, /Wendy&#x27;s Instant Win/, 'branded with the machine, not a generic title');
    assert.match(html, /Rub the foil/i, 'the pre-reveal state prompts you to scratch');
    assert.match(html, /Scratch it all/i, 'and offers a way to reveal it without dragging');
  });

  test('a losing card says so without pretending otherwise', () => {
    const html = renderToStaticMarkup(
      <ScratchCard
        card={card({ won: false, payout: 0, label: 'NO WIN', tier: 'none', flavour: 'Not this time.' })}
      />
    );

    assert.ok(html.includes('NO WIN'));
    assert.ok(html.includes('Not this time.'));
    assert.ok(!html.includes('added to your credit'), 'and claims no winnings');
  });

  test('the prize is in the markup, so a reveal never depends on the canvas', () => {
    // The draw is settled server-side before this renders. If the canvas cannot run,
    // the result must still be readable rather than lost behind foil forever.
    const html = renderToStaticMarkup(<ScratchCard card={card()} />);
    assert.ok(html.includes('$2.00'), 'the prize text is server-rendered, not canvas-painted');
    assert.ok(html.includes('aria-live'), 'and announced to assistive tech');
  });

  test('the jackpot is dressed differently from an ordinary win', () => {
    const plain = renderToStaticMarkup(<ScratchCard card={card()} />);
    const big = renderToStaticMarkup(
      <ScratchCard card={card({ tier: 'jackpot', payout: 10, label: '$10.00' })} />
    );
    assert.notEqual(plain, big, 'a jackpot should not render identically to $2');
    assert.ok(big.includes('$10.00'));
  });

  test('no card, no dialog', () => {
    assert.equal(renderToStaticMarkup(<ScratchCard card={null} />), '');
  });
});
