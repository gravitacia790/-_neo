import { API } from './api.js';
import { APPSTATE } from './core-state.js';
import { bindEventListActions, promptAndRegister } from './events-actions.js';
import { buildEventCardHtml, renderEventsState } from './events-ui.js';
import { getUiErrorMessage, isRetriableApiError, notify, retryPromise } from './utils.js';
var eventDestination = null;
var renderVersion = 0;

export function queueEventDestination(eventId, register) {
  eventDestination = { id: Number(eventId), register: !!register };
}

function addNextPage(container, pagination, events, meId, version) {
  if (!pagination || pagination.page >= pagination.totalPages) return;
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'ghost-btn';
  button.dataset.action = 'more-events';
  button.textContent = 'Показать ещё';
  container.appendChild(button);
  button.addEventListener('click', async function () {
    button.disabled = true;
    button.textContent = 'Загрузка…';
    try {
      var resp = await API.getEvents(pagination.page + 1, pagination.limit);
      if (version !== renderVersion || !button.isConnected) return;
      // A notification may have pinned a later card above the first page.
      var known = new Set(events.map(function (event) { return String(event.id); }));
      var next = resp.events.filter(function (event) { return !known.has(String(event.id)); });
      var template = document.createElement('template');
      template.innerHTML = next.map(function (event) { return buildEventCardHtml(event, meId); }).join('');
      bindEventListActions(template.content);
      var first = template.content.firstElementChild;
      button.replaceWith(template.content);
      var combined = events.concat(next);
      APPSTATE.setEventsCache(combined);
      addNextPage(container, resp.pagination, combined, meId, version);
      if (first) {
        first.tabIndex = -1;
        first.focus({ preventScroll: true });
      }
    } catch (err) {
      if (version !== renderVersion) return;
      button.disabled = false;
      button.textContent = 'Показать ещё';
      notify(getUiErrorMessage(err, 'Не удалось загрузить следующую страницу.'));
    }
  });
}

export function renderEvents() {
  var container = document.getElementById('eventsList');
  if (!container) return;
  var version = ++renderVersion;
  var destination = eventDestination;
  renderEventsState(container, 'loading');
  return retryPromise(function () {
    return API.getEvents();
  }, { attempts: 2, delayMs: 350, shouldRetry: isRetriableApiError })
    .then(async function (resp) {
      if (version !== renderVersion) return;
      var events = resp.events;
      var target = null;
      var destinationError = '';
      if (destination) {
        try {
          var detail = await API.getEvent(destination.id);
          target = detail.event;
          events = [target].concat(events.filter(function (event) { return Number(event.id) !== destination.id; }));
        } catch (err) {
          destinationError = getUiErrorMessage(err, 'Не удалось открыть мероприятие.');
        }
        if (version !== renderVersion) return;
        if (eventDestination === destination) eventDestination = null;
      }
      APPSTATE.setEventsCache(events);
      if (destinationError) notify(destinationError);
      if (!events.length) {
        renderEventsState(container, 'empty', 'Нет мероприятий. Создайте первое!');
        return;
      }
      var meId = (API.getUser() || {}).id;
      container.innerHTML = events.map(function (ev) { return buildEventCardHtml(ev, meId); }).join('');
      bindEventListActions(container);
      addNextPage(container, resp.pagination, events, meId, version);
      var panel = document.getElementById('events');
      if (target && panel && panel.classList.contains('active')) {
        var card = container.querySelector('.event-card[data-id="' + destination.id + '"]');
        if (card) {
          card.classList.add('event-card--target');
          card.setAttribute('tabindex', '-1');
          card.focus({ preventScroll: true });
          card.scrollIntoView({ block: 'start', behavior: 'auto' });
        }
        if (destination.register && Number(target.creatorId) !== Number(meId)) {
          if (target.registrations.length >= Number(target.max)) notify('Регистрация на это мероприятие закрыта: свободных мест нет.');
          else if (target.alreadyRegistered) notify('Вы уже записаны на это мероприятие');
          else promptAndRegister(target.id, target.title);
        }
      }
    })
    .catch(function (err) {
      if (version !== renderVersion) return;
      renderEventsState(container, 'error', getUiErrorMessage(err, 'Не удалось загрузить мероприятия.'));
      var retryBtn = container.querySelector('[data-action="retry-events"]');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          renderEvents();
        });
      }
    });
}
