import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseEnv } from 'node:util';
import { afterEach, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { configurePush } = require('../scripts/deploy/configure-push');
const webPush = require('web-push');
const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});
function fixture(contents) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gravitacia-push-config-'));
  directories.push(directory);
  const file = path.join(directory, 'app.env');
  fs.writeFileSync(file, contents, { mode: 0o640 });
  return file;
}

it('creates valid keys, preserves other settings and backs up the original file', () => {
  const original = 'APP_URL="https://example.test"\nDATABASE_URL="postgres://synthetic"\nJWT_SECRET=synthetic-secret\n';
  const file = fixture(original);
  const result = configurePush(file);
  expect(result).toMatchObject({ changed: true, keyPairCreated: true });
  expect(fs.readFileSync(result.backupPath, 'utf8')).toBe(original);
  const env = parseEnv(fs.readFileSync(file, 'utf8'));
  expect(env.DATABASE_URL).toBe('postgres://synthetic');
  expect(env.JWT_SECRET).toBe('synthetic-secret');
  expect(() => webPush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY)).not.toThrow();
  if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o640);
});

it('keeps the same keys and creates no new backup when rerun', () => {
  const file = fixture('APP_URL=https://example.test\r\n');
  configurePush(file);
  const configured = fs.readFileSync(file, 'utf8');
  expect(configurePush(file)).toEqual({ changed: false, keyPairCreated: false });
  expect(fs.readFileSync(file, 'utf8')).toBe(configured);
  expect(fs.readdirSync(path.dirname(file))).toHaveLength(2);
});

it('derives a missing public key from the existing private key', () => {
  const keys = webPush.generateVAPIDKeys();
  const file = fixture(`APP_URL=https://example.test\nVAPID_PRIVATE_KEY=${keys.privateKey}\n`);
  configurePush(file);
  const env = parseEnv(fs.readFileSync(file, 'utf8'));
  expect(env.VAPID_PRIVATE_KEY).toBe(keys.privateKey);
  expect(env.VAPID_PUBLIC_KEY).toBe(keys.publicKey);
});

it('refuses to replace a public key when the private key is missing', () => {
  const file = fixture('APP_URL=https://example.test\nVAPID_PUBLIC_KEY=existing-key\n');
  const original = fs.readFileSync(file, 'utf8');
  expect(() => configurePush(file)).toThrow('Restore the original private key');
  expect(fs.readFileSync(file, 'utf8')).toBe(original);
  expect(fs.readdirSync(path.dirname(file))).toHaveLength(1);
});

it('refuses mismatched keys and accepts an explicit contact address', () => {
  const a = webPush.generateVAPIDKeys();
  const b = webPush.generateVAPIDKeys();
  const file = fixture(`APP_URL=https://example.test\nVAPID_PUBLIC_KEY=${a.publicKey}\nVAPID_PRIVATE_KEY=${b.privateKey}\n`);
  expect(() => configurePush(file)).toThrow('do not match');
  const second = fixture('NODE_ENV=production\n');
  configurePush(second, 'mailto:admin@example.test');
  expect(parseEnv(fs.readFileSync(second, 'utf8')).VAPID_SUBJECT).toBe('mailto:admin@example.test');
});
