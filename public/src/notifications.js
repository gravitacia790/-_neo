import { OVERLAY } from './overlay.js';
import { SHELLDOM } from './shell-dom.js';
import { confirmDialog, getUiErrorMessage } from './utils.js';
import { API } from './api.js';
import { renderEvents } from './events.js';
import { renderDirectors } from './directors.js';
import { notify } from './utils.js';
import { html as h } from './html.js';
import { WS } from './ws.js';
export var NOTIF = (function () {
  var UNREAD_KEY = 'unreadCount';
  var dropdownVisible = false;
  var initialized = false;
  var listVersion = 0;

  function getUnread() {
    var parsed = parseInt(localStorage.getItem(UNREAD_KEY) || '0', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  function setUnread(n) {
    var normalized = Number.isFinite(Number(n)) ? Number(n) : 0;
    if (normalized < 0) normalized = 0;
    localStorage.setItem(UNREAD_KEY, String(normalized));
    updateBadge();
  }

  function updateBadge() {
    var count = getUnread();
    SHELLDOM.syncBadge(SHELLDOM.byId('notifBadge'), count);
  }

  function toggleDropdown() {
    dropdownVisible = !dropdownVisible;
    var dd = SHELLDOM.byId('notifDropdown');
    var bell = SHELLDOM.byId('notifBell');
    if (!dd) return;
    OVERLAY.toggle(bell, dd, dropdownVisible);
    if (dropdownVisible) loadList();
  }

  function closeDropdown() {
    dropdownVisible = false;
    OVERLAY.toggle(SHELLDOM.byId('notifBell'), SHELLDOM.byId('notifDropdown'), false);
  }

  function openDropdown() {
    dropdownVisible = true;
    OVERLAY.toggle(SHELLDOM.byId('notifBell'), SHELLDOM.byId('notifDropdown'), true);
    loadList();
  }

  function renderNotificationItem(n) {
    var actions = '';
    var pendingRequest = n.type === 'phone_visibility_request' && n.request_status === 'pending';
    if (pendingRequest && n.entity_id) {
      actions = h`<div class="notif-actions"><button type="button" data-notification-action="approved" data-request-id="${n.entity_id}">Разрешить</button><button type="button" data-notification-action="rejected" data-request-id="${n.entity_id}">Отклонить</button></div>`;
    } else if (n.type === 'phone_visibility_request' && n.request_status) {
      actions = h`<div class="notif-hint">${n.request_status === 'approved' ? 'Номер разрешён' : 'Запрос отклонён'}</div>`;
    }
    var href = '';
    var linkLabel = '';
    if (n.type === 'admin_announcement' && n.entity_id) {
      href = '#announcement/' + n.entity_id;
      linkLabel = 'Открыть публикацию';
    } else if (n.type === 'event_created' || n.type === 'event_registered') {
      if (!n.entity_id) {
        href = '#events';
        linkLabel = 'Открыть мероприятия';
      } else if (n.event_id && n.event_status === 'published' && !n.event_deleted_at) {
        var register = n.type === 'event_created' && Number(n.event_creator_id) !== Number((API.getUser() || {}).id);
        href = '#events/' + n.event_id + (register ? '/register' : '');
        linkLabel = register ? 'Перейти к регистрации' : 'Открыть мероприятие';
      } else {
        actions = h`<div class="notif-hint">Мероприятие больше недоступно</div>`;
      }
    }
    var content = href
      ? h`<a class="notif-open" href="${href}"><span class="notif-title">${n.title}</span><span class="notif-msg">${n.message}</span><span class="notif-link-label">${linkLabel}</span></a>`
      : h`<div class="notif-title">${n.title}</div><div class="notif-msg">${n.message}</div>`;
    var time = new Date(n.created_at);
    var timeLabel = Number.isNaN(time.getTime()) ? n.created_at : time.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    return h`<div class="notif-item${n.read ? '' : ' notif-unread'}" data-id="${n.id}">${content}${actions}<div class="notif-footer"><time class="notif-time">${timeLabel}</time>${pendingRequest ? '' : h`<button class="notif-delete" type="button" data-delete-notification="${n.id}" aria-label="Удалить уведомление: ${n.title}">Удалить</button>`}</div></div>`;
  }

  function markItemRead(item) {
    if (!item || !item.classList.contains('notif-unread')) return Promise.resolve();
    var id = parseInt(item.getAttribute('data-id'), 10);
    return API.markNotificationRead([id]).then(function () {
      item.classList.remove('notif-unread');
      setUnread(Math.max(0, getUnread() - 1));
      var deleteRead = document.getElementById('notifDeleteRead');
      if (deleteRead && item.querySelector('[data-delete-notification]')) deleteRead.disabled = false;
    });
  }

  function loadList() {
    var list = document.getElementById('notifList');
    if (!list) return;
    var version = ++listVersion;
    var scrollTop = list.scrollTop;
    list.innerHTML = '<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>';
    return API.getNotifications().then(function (resp) {
      if (version !== listVersion) return;
      setUnread(resp.unread);
      var deleteRead = document.getElementById('notifDeleteRead');
      if (deleteRead) deleteRead.disabled = !resp.clearableRead;
      if (!resp.items.length) {
        list.innerHTML = '<div class="dropdown-empty-state">Нет уведомлений</div>';
        return;
      }
      var html = resp.items.map(renderNotificationItem).join('');
      list.innerHTML = html;
      list.scrollTop = scrollTop;
      list.querySelectorAll('.notif-open').forEach(function (link) {
        link.addEventListener('click', closeDropdown);
      });
      list.querySelectorAll('[data-delete-notification]').forEach(function (button) {
        button.addEventListener('click', function (event) {
          event.stopPropagation();
          button.disabled = true;
          API.deleteNotification(button.getAttribute('data-delete-notification')).then(function (result) {
            setUnread(result.unread);
            return loadList();
          }).catch(function (err) {
            button.disabled = false;
            notify(getUiErrorMessage(err, 'Не удалось удалить уведомление.'));
          });
        });
      });
      list.querySelectorAll('[data-notification-action]').forEach(function (button) {
        button.addEventListener('click', function (event) {
          event.stopPropagation();
          var item = button.closest('.notif-item');
          var requestId = parseInt(button.getAttribute('data-request-id'), 10);
          var decision = button.getAttribute('data-notification-action');
          list.querySelectorAll('[data-notification-action][data-request-id="' + requestId + '"]').forEach(function (action) {
            action.disabled = true;
          });
          API.respondPhoneNumberRequest(requestId, decision)
            .then(function (result) {
              var actions = item ? item.querySelector('.notif-actions') : null;
              if (actions) actions.textContent = result.status === 'approved' ? 'Номер разрешён' : 'Запрос отклонён';
              return markItemRead(item).then(loadList);
            })
            .catch(function (err) {
              list.querySelectorAll('[data-notification-action][data-request-id="' + requestId + '"]').forEach(function (action) {
                action.disabled = false;
              });
              notify(err.message || 'Не удалось обработать запрос');
            });
        });
      });
      list.querySelectorAll('.notif-item.notif-unread').forEach(function (el) {
        el.addEventListener('click', function () {
          markItemRead(el).catch(function () {});
        });
      });
    }).catch(function (err) {
      if (version !== listVersion) return;
      list.innerHTML = h`<div class="dropdown-empty-state">${getUiErrorMessage(err, 'Не удалось загрузить уведомления.')}</div>`;
    });
  }

  function onNewNotification(data) {
    setUnread(getUnread() + 1);
    var title = data.title || '';
    var msg = data.message || '';
    notify(title + (msg ? ': ' + msg : ''));
    if (dropdownVisible) loadList();
    if (data.type === 'event_created' || data.type === 'event_registered' || data.type === 'event_deleted') {
      var eventsPanel = document.getElementById('events');
      if (eventsPanel && eventsPanel.classList.contains('active')) {
        renderEvents();
      }
    }
    if (data.type === 'phone_visibility_response') {
      var directorsPanel = document.getElementById('directors');
      if (directorsPanel && directorsPanel.classList.contains('active')) renderDirectors(false);
    }
  }

  function refresh() {
    if (!API.isAuthed()) return;
    if (dropdownVisible) { loadList(); return; }
    API.getNotifications().then(function (resp) {
      setUnread(resp && typeof resp.unread === 'number' ? resp.unread : 0);
    }).catch(function () {});
  }

  function init() {
    if (initialized) { refresh(); return; }
    initialized = true;
    updateBadge();
    var bell = SHELLDOM.byId('notifBell');
    if (bell) bell.addEventListener('click', toggleDropdown);
    API.getNotifications()
      .then(function (resp) {
        setUnread(resp && typeof resp.unread === 'number' ? resp.unread : 0);
      })
      .catch(function () {
        setUnread(0);
      });
    OVERLAY.closeOnOutside(SHELLDOM.byId('notifDropdown'), bell, function () { return dropdownVisible; }, closeDropdown);
    OVERLAY.closeOnEscape(closeDropdown);
    WS.onNotification = onNewNotification;
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refresh();
    });

    var markAllBtn = document.getElementById('notifMarkAllRead');
    if (markAllBtn) {
      markAllBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        API.markAllNotificationsRead().then(function () {
          setUnread(0);
          document.querySelectorAll('.notif-item.notif-unread').forEach(function (el) { el.classList.remove('notif-unread'); });
          loadList();
        }).catch(function () {});
      });
    }
    var deleteReadBtn = document.getElementById('notifDeleteRead');
    if (deleteReadBtn) {
      deleteReadBtn.addEventListener('click', function (event) {
        event.stopPropagation();
        closeDropdown();
        confirmDialog({
          title: 'Удалить прочитанные уведомления?',
          message: 'Мероприятия и записи участников сохранятся. Неотвеченные запросы на номер телефона останутся в колокольчике.',
          confirmText: 'Удалить прочитанные',
        }).then(function (confirmed) {
          if (!confirmed) return;
          deleteReadBtn.disabled = true;
          return API.deleteReadNotifications().then(function (result) {
            setUnread(result.unread);
            notify(result.removed ? 'Прочитанные уведомления удалены' : 'Нет прочитанных уведомлений для удаления');
            openDropdown();
          });
        }).catch(function (err) {
          deleteReadBtn.disabled = false;
          notify(getUiErrorMessage(err, 'Не удалось очистить уведомления.'));
        });
      });
    }
  }

  return { init: init, updateBadge: updateBadge, loadList: loadList, openDropdown: openDropdown, closeDropdown: closeDropdown };
})();
