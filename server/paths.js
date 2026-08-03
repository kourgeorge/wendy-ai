import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const DATA_DIR = join(ROOT, 'data');
export const WEB_DIST = join(ROOT, 'web', 'dist');

/**
 * Where live state lives. Overridable so tests can run against a throwaway store
 * without touching the deployed machine.
 */
export const STORE_DIR = process.env.VENDING_STORE_DIR
  ? resolve(process.env.VENDING_STORE_DIR)
  : join(ROOT, 'store');

export const MACHINE_FILE = join(STORE_DIR, 'machine.json');
export const USERS_FILE = join(STORE_DIR, 'users.json');
export const GRANTS_FILE = join(STORE_DIR, 'grants.json');
export const EVENTS_FILE = join(STORE_DIR, 'events.jsonl');
export const BROADCASTS_FILE = join(STORE_DIR, 'broadcasts.json');
export const CONVERSATIONS_DIR = join(STORE_DIR, 'conversations');

export const PRODUCTS_FILE = join(DATA_DIR, 'products.json');
export const SUPPLIERS_FILE = join(DATA_DIR, 'suppliers.json');
export const LOTTERY_FILE = join(DATA_DIR, 'lottery.json');

export function conversationFile(userId) {
  return join(CONVERSATIONS_DIR, `${userId}.json`);
}
