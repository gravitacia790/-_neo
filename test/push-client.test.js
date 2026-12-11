import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Execute the browser module with controlled permissions and service-worker activation.
const source = readFileSync(new URL('../public/src/push-client.js', import.meta.url), 'utf8')
  .replace("import { API } from './api.js';", '')
  .replaceAll('export ', '');
let client, api, notification, subscription, registration, button, status, window, navigator;

beforeEach(() => {
  subscription = { endpoint: 'https://push.example.test/device', toJSON: () => ({ endpoint: subscription.endpoint }), unsubscribe: vi.fn().mockResolvedValue(true) };
  registration = { pushManager: { getSubscription: vi.fn().mockResolvedValue(null), subscribe: vi.fn().mockResolvedValue(subscription) } };
  api = {
    isAuthed: () => true, getUser: vi.fn(() => ({ id: 1 })),
    getPushConfig: vi.fn().mockResolvedValue({ enabled: true, vapidPublicKey: 'AQID' }),
    subscribePush: vi.fn().mockResolvedValue({ ok: true }), unsubscribePush: vi.fn().mockResolvedValue({ ok: true }),
  };
  notification = { permission: 'default', requestPermission: vi.fn().mockImplementation(async () => { notification.permission = 'granted'; return 'granted'; }) };
  button = { addEventListener: vi.fn() };
  status = {};
  window = { isSecureContext: true, Notification: notification, PushManager: {}, matchMedia: () => ({ matches: false }), addEventListener: vi.fn() };
  navigator = { userAgent: 'Android', serviceWorker: { register: vi.fn().mockResolvedValue(registration), ready: Promise.resolve(registration), getRegistration: vi.fn().mockResolvedValue(registration) } };
  client = vm.createContext({
    API: api, window, navigator, Notification: notification, Uint8Array, atob,
    document: { querySelectorAll: (selector) => selector === '[data-push-status]' ? [status] : [button], addEventListener: vi.fn() },
  });
  vm.runInContext(source, client);
});

describe('mobile push subscription', () => {
  it('waits for an explicit click before requesting permission', async () => {
    await client.initPushClient();
    expect(notification.requestPermission).not.toHaveBeenCalled();
    expect(button.textContent).toBe('Включить уведомления');
    const pending = client.enablePushNotifications();
    expect(notification.requestPermission).toHaveBeenCalledOnce();
    await pending;
    expect(api.subscribePush).toHaveBeenCalledOnce();
    expect(status.textContent).toBe('Уведомления включены на этом устройстве.');
    expect(button.hidden).toBe(true);
  });

  it('waits until the service worker is active before subscribing', async () => {
    notification.permission = 'granted';
    let activate;
    navigator.serviceWorker.ready = new Promise((resolve) => { activate = resolve; });
    const pending = client.initPushClient();
    await Promise.resolve();
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    activate(registration);
    await pending;
    expect(registration.pushManager.subscribe).toHaveBeenCalledOnce();
  });

  it('shows success only after the server has saved the device subscription', async () => {
    notification.permission = 'granted';
    let save;
    api.subscribePush.mockImplementation(() => new Promise((resolve) => { save = resolve; }));
    const pending = client.initPushClient();
    await vi.waitFor(() => expect(api.subscribePush).toHaveBeenCalledOnce());
    expect(status.textContent).not.toContain('включены');
    expect(button.hidden).toBe(true);
    save({ ok: true });
    await pending;
    expect(status.textContent).toBe('Уведомления включены на этом устройстве.');
    expect(button.hidden).toBe(true);
  });

  it('keeps the enable action available if the permission prompt was dismissed', async () => {
    notification.requestPermission.mockResolvedValue('default');
    await client.initPushClient();
    await client.enablePushNotifications();
    expect(status.textContent).toContain('Разрешение не получено');
    expect(button.hidden).toBe(false);
    expect(button.textContent).toBe('Включить уведомления');
    expect(api.subscribePush).not.toHaveBeenCalled();
  });

  it('retries after a temporary save failure and reuses the browser subscription', async () => {
    notification.permission = 'granted';
    registration.pushManager.getSubscription.mockResolvedValue(subscription);
    api.subscribePush.mockRejectedValueOnce(new Error('offline'));
    await client.initPushClient();
    expect(status.textContent).toContain('Не удалось');
    await client.initPushClient();
    expect(api.subscribePush).toHaveBeenCalledTimes(2);
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(status.textContent).toBe('Уведомления включены на этом устройстве.');
    expect(button.hidden).toBe(true);
  });

  it('does not prompt when push is disabled on the server', async () => {
    api.getPushConfig.mockResolvedValue({ enabled: false });
    await client.initPushClient();
    expect(status.textContent).toContain('не настроены на сервере');
    expect(button.hidden).toBe(true);
    expect(notification.requestPermission).not.toHaveBeenCalled();
    expect(navigator.serviceWorker.register).not.toHaveBeenCalled();
  });

  it('explains denied permissions without asking repeatedly', async () => {
    notification.permission = 'denied';
    await client.initPushClient();
    expect(status.textContent).toContain('настройках');
    expect(status.textContent).toContain('вернитесь в профиль');
    expect(button.hidden).toBe(true);
    await client.enablePushNotifications();
    expect(notification.requestPermission).not.toHaveBeenCalled();
  });

  it('updates the status after returning from the phone permission settings', async () => {
    notification.permission = 'denied';
    await client.initPushClient();
    const onVisible = client.document.addEventListener.mock.calls.find(([type]) => type === 'visibilitychange')[1];
    notification.permission = 'granted';
    client.document.visibilityState = 'visible';
    onVisible();
    await vi.waitFor(() => expect(status.textContent).toBe('Уведомления включены на этом устройстве.'));
    expect(button.hidden).toBe(true);
    expect(notification.requestPermission).not.toHaveBeenCalled();
  });

  it('explains installation on iPhone and allows a Home Screen app to subscribe', async () => {
    navigator.userAgent = 'iPhone';
    await client.initPushClient();
    expect(status.textContent).toContain('На экран Домой');
    expect(api.getPushConfig).not.toHaveBeenCalled();
    navigator.standalone = true;
    await client.initPushClient();
    await client.enablePushNotifications();
    expect(api.subscribePush).toHaveBeenCalledOnce();
  });

  it('removes the subscription on logout and saves it again on another login', async () => {
    notification.permission = 'granted';
    registration.pushManager.getSubscription.mockResolvedValue(subscription);
    await client.initPushClient();
    await client.disconnectPushClient();
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(api.unsubscribePush).toHaveBeenCalledWith(subscription.endpoint);
    api.getUser.mockReturnValue({ id: 2 });
    await client.initPushClient();
    expect(api.subscribePush).toHaveBeenCalledTimes(2);
  });
});
