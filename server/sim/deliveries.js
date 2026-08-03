/**
 * Supplier orders arriving. Called at the top of each daily cycle.
 * Mutates `machine`; the caller holds the store lock.
 */

import { addToStorage } from '../machine-ops.js';

export function processDeliveries(machine) {
  const arriving = machine.orders.pending.filter(order => order.delivery_day <= machine.day);
  if (arriving.length === 0) return [];

  const delivered = [];

  for (const order of arriving) {
    for (const item of order.items) {
      addToStorage(machine, item.product, item.quantity);
    }

    machine.orders.completed.push({ ...order, delivered_day: machine.day });
    delivered.push({
      order_id: order.order_id,
      supplier: order.supplier,
      items: order.items,
      summary: `Delivery from ${order.supplier}: ${order.items
        .map(i => `${i.quantity}x ${i.product}`)
        .join(', ')}`,
    });
  }

  machine.orders.pending = machine.orders.pending.filter(
    order => order.delivery_day > machine.day
  );

  // Keep completed-order history bounded on a long-lived deployment.
  if (machine.orders.completed.length > 500) {
    machine.orders.completed = machine.orders.completed.slice(-400);
  }

  return delivered;
}
