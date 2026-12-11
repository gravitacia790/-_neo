import { API } from './api.js';

var PUSH = { pending: null, config: null, registration: null, bound: false, userId: null };

function urlBase64ToUint8Array(base64String) {
  var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  var rawData = atob((base64String + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(rawData, function (char) { return char.charCodeAt(0); });
}

function showStatus(message, label, disabled) {
  document.querySelectorAll('[data-push-status]').forEach(function (el) { el.textContent = message; });
  document.querySelectorAll('[data-enable-push]').forEach(function (button) {
    button.hidden = !label;
    button.disabled = !!disabled;
    if (label) button.textContent = label;
  });
}

function unsupportedMessage() {
  if (!window.isSecureContext) return 'Для уведомлений откройте сайт по защищённому адресу HTTPS.';
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var standalone = navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
  if (isIOS && !standalone) {
    return 'На iPhone: откройте сайт в Safari, нажмите «Поделиться» → «На экран Домой». Затем откройте «Гравитацию» через значок и включите уведомления. Требуется iOS 16.4 или новее.';
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return 'Этот браузер не поддерживает уведомления. Откройте сайт в актуальном браузере на телефоне.';
  }
  return '';
}

async function syncSubscription() {
  var user = API.getUser();
  if (!user || user.id !== PUSH.userId) return;
  var registration = PUSH.registration;
  var subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(PUSH.config.vapidPublicKey),
    });
  }
  // A new login must save the device subscription again, even after an earlier failure.
  if (!API.getUser() || API.getUser().id !== user.id) return;
  await API.subscribePush(subscription.toJSON ? subscription.toJSON() : subscription);
  showStatus('Уведомления подключены на этом устройстве: запросы на открытие телефона и мероприятия.', 'Проверить подключение');
}

async function preparePush() {
  PUSH.config = null;
  PUSH.registration = null;
  var unsupported = unsupportedMessage();
  if (unsupported) { showStatus(unsupported); return; }
  if (!API.isAuthed()) return;
  PUSH.userId = API.getUser().id;
  showStatus('Проверяем подключение уведомлений…', 'Подождите…', true);
  var cfg = await API.getPushConfig();
  if (!cfg || !cfg.enabled || !cfg.vapidPublicKey) {
    showStatus('Уведомления на телефон пока не настроены на сервере. Сообщите администратору. Запросы доступны здесь, в колокольчике.', 'Проверить подключение');
    return;
  }
  await navigator.serviceWorker.register('/sw.js');
  PUSH.registration = await navigator.serviceWorker.ready;
  PUSH.config = cfg;
  if (Notification.permission === 'denied') {
    showStatus('Уведомления запрещены. Разрешите их для «Гравитации» в настройках браузера или телефона, затем проверьте подключение.', 'Проверить подключение');
  } else if (Notification.permission === 'granted') {
    await syncSubscription();
  } else {
    showStatus('Включите уведомления, чтобы получать запросы на открытие телефона и новости мероприятий, даже когда сайт закрыт.', 'Включить уведомления');
  }
}

function showFailure() {
  showStatus('Не удалось подключить уведомления. Проверьте интернет и попробуйте ещё раз.', 'Повторить подключение');
}

export function enablePushNotifications() {
  if (PUSH.pending) return PUSH.pending;
  if (!PUSH.config || !PUSH.registration || Notification.permission === 'denied') return initPushClient();
  // Call directly from the button handler, before any network or worker await.
  var permission = Notification.permission === 'granted'
    ? Promise.resolve('granted') : Notification.requestPermission();
  showStatus('Подключаем уведомления…', 'Подождите…', true);
  PUSH.pending = permission.then(async function (result) {
    if (result === 'granted') await syncSubscription();
    else if (result === 'denied') showStatus('Уведомления запрещены. Разрешите их в настройках браузера или телефона.', 'Проверить подключение');
    else showStatus('Разрешение не получено. Нажмите кнопку и разрешите уведомления.', 'Включить уведомления');
  }).catch(showFailure).finally(function () { PUSH.pending = null; });
  return PUSH.pending;
}

export function initPushClient() {
  if (!PUSH.bound) {
    PUSH.bound = true;
    document.querySelectorAll('[data-enable-push]').forEach(function (button) {
      button.addEventListener('click', enablePushNotifications);
    });
    window.addEventListener('focus', function () { if (API.isAuthed()) initPushClient(); });
  }
  if (PUSH.pending) return PUSH.pending;
  PUSH.pending = preparePush().catch(showFailure).finally(function () { PUSH.pending = null; });
  return PUSH.pending;
}

export async function disconnectPushClient() {
  // Remove this device before logging out so another account cannot receive its notifications.
  if (PUSH.pending) await PUSH.pending;
  if ('serviceWorker' in navigator) {
    var registration = await navigator.serviceWorker.getRegistration('/');
    var subscription = registration && await registration.pushManager.getSubscription();
    if (subscription) {
      await subscription.unsubscribe();
      await API.unsubscribePush(subscription.endpoint);
    }
  }
  PUSH.config = null;
  PUSH.registration = null;
  PUSH.userId = null;
}
