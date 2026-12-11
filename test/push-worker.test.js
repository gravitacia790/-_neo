import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, expect, it, vi } from 'vitest';

let handlers, worker;
beforeEach(() => {
  handlers = {};
  worker = {
    location: { origin: 'https://gravitacia.example.test' },
    addEventListener: (type, callback) => { handlers[type] = callback; },
    registration: { showNotification: vi.fn().mockResolvedValue(undefined) },
    clients: { matchAll: vi.fn().mockResolvedValue([]), openWindow: vi.fn().mockResolvedValue(undefined) },
  };
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self: worker, URL });
});

it('displays incoming contact requests with a link to the approval list', async () => {
  let pending;
  handlers.push({
    data: { json: () => ({ title: 'Запрос на номер телефона', body: 'Коллега запрашивает телефон', url: '/#notifications', type: 'phone_visibility_request' }) },
    waitUntil: (promise) => { pending = promise; },
  });
  await pending;
  expect(worker.registration.showNotification).toHaveBeenCalledWith('Запрос на номер телефона', expect.objectContaining({
    icon: '/icons/icon-192.png', data: { url: '/#notifications', type: 'phone_visibility_request' },
  }));
});

it('reuses and focuses an existing app window for events', async () => {
  const focus = vi.fn().mockResolvedValue(undefined);
  const navigate = vi.fn().mockResolvedValue({ focus });
  worker.clients.matchAll.mockResolvedValue([{ url: worker.location.origin + '/', navigate }]);
  let pending;
  handlers.notificationclick({ notification: { close: vi.fn(), data: { url: '/#events' } }, waitUntil: (promise) => { pending = promise; } });
  await pending;
  expect(navigate).toHaveBeenCalledWith(worker.location.origin + '/#events');
  expect(focus).toHaveBeenCalledOnce();
  expect(worker.clients.openWindow).not.toHaveBeenCalled();
});

it('opens a new app window when the website is closed', async () => {
  let pending;
  handlers.notificationclick({ notification: { close: vi.fn(), data: { url: '/#notifications' } }, waitUntil: (promise) => { pending = promise; } });
  await pending;
  expect(worker.clients.openWindow).toHaveBeenCalledWith(worker.location.origin + '/#notifications');
});
