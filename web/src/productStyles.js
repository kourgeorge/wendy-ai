/**
 * How each product looks on the shelf. Every product shows as a single large
 * icon that floats in its lane, tinted by the product's own colour, so the
 * machine reads as a machine at a glance rather than a table.
 */

const COLORS = {
  'Coca-Cola': '#d1332e',
  Pepsi: '#1f4fa3',
  Sprite: '#2f9e4f',
  'Mountain Dew': '#7fb832',
  'Bottled Water': '#5aa9dd',
  'Energy Drink': '#8b5cf6',
  'Orange Juice': '#ee8b2b',
  'Iced Tea': '#b06b2c',
  Chips: '#e0a72e',
  'Candy Bar': '#7c4b28',
  Cookies: '#c08348',
  Pretzels: '#c9954f',
  'Granola Bar': '#a3794a',
  'Trail Mix': '#8a6640',
  Gum: '#dd639a',
  Crackers: '#d4ab63',
  'Lottery Card': '#f5c542',
};

/**
 * The glyph shown in the lane. There is no emoji for half of these products,
 * so a few lean on the flavour instead of the packaging — Sprite is a lemon,
 * Mountain Dew is a mountain — which still tells the slots apart, and the
 * product name is printed underneath either way.
 */
const ICONS = {
  'Coca-Cola': '🥤',
  Pepsi: '🫧',
  Sprite: '🍋',
  'Mountain Dew': '🏔️',
  'Bottled Water': '💧',
  'Energy Drink': '⚡',
  'Orange Juice': '🍊',
  'Iced Tea': '🍵',
  Chips: '🥔',
  'Candy Bar': '🍫',
  Cookies: '🍪',
  Pretzels: '🥨',
  'Granola Bar': '🌾',
  'Trail Mix': '🥜',
  Gum: '🍬',
  Crackers: '🍘',
  'Lottery Card': '🎟️',
};

const FALLBACK_COLOR = {
  beverage: '#4b8fc4',
  snack: '#b78a4e',
  lottery: '#f5c542',
  other: '#6b7280',
};

const FALLBACK_ICON = {
  beverage: '🥤',
  snack: '🍫',
  lottery: '🎟️',
  other: '📦',
};

export function productColor(product, category) {
  return COLORS[product] ?? FALLBACK_COLOR[category] ?? FALLBACK_COLOR.other;
}

export function productIcon(product, category) {
  return ICONS[product] ?? FALLBACK_ICON[category] ?? FALLBACK_ICON.other;
}
