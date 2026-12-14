import { API } from './api.js';
import { APPSTATE } from './core-state.js';
import { confirmDialog, notify } from './utils.js';

var REFRESH_KEY = 'gravitacia:page-refresh';
var MAX_AGE = 2 * 60 * 1000;
var THRESHOLD = 120;
var bound = false;
var busy = false;
var gesture = null;
var formBaselines = {};

function formState(root) {
  if (!root) return '';
  return JSON.stringify(Array.from(root.querySelectorAll('input, textarea, select')).filter(function (field) {
    return !field.disabled && !field.readOnly && !field.closest('#ratingDisplay, .ai-permissions') && !['button', 'submit', 'hidden'].includes(field.type);
  }).map(function (field) {
    return [field.id || field.className, field.type, field.type === 'checkbox' || field.type === 'radio' ? field.checked : field.value];
  }));
}

export function rememberRefreshForms() {
  ['profile', 'school'].forEach(function (id) { formBaselines[id] = formState(document.getElementById(id)); });
}

function hasUnsavedChanges() {
  if (['profile', 'school'].some(function (id) {
    return formBaselines[id] !== undefined && formBaselines[id] !== formState(document.getElementById(id));
  })) return true;
  return Array.from(document.querySelectorAll('#events .create-event-card input, #events .create-event-card textarea, #admin .admin-form-card input, #admin .admin-form-card textarea, #admin .admin-form-card select, #development input, #development textarea')).some(function (field) {
    if (field.disabled || field.readOnly || ['button', 'submit', 'hidden'].includes(field.type)) return false;
    if (field.type === 'checkbox' || field.type === 'radio') return field.checked !== field.defaultChecked;
    if (field.tagName === 'SELECT') return Array.from(field.options).some(function (option, index) {
      return option.selected !== (option.defaultSelected || (index === 0 && !Array.from(field.options).some(function (item) { return item.defaultSelected; })));
    });
    return field.value !== field.defaultValue;
  });
}

export function readPendingPageRefresh() {
  try {
    var record = JSON.parse(sessionStorage.getItem(REFRESH_KEY) || 'null');
    if (record && typeof record.createdAt === 'number' && Date.now() - record.createdAt >= 0 && Date.now() - record.createdAt < MAX_AGE) return record;
    sessionStorage.removeItem(REFRESH_KEY);
  } catch (_) { /* Storage is optional until the user explicitly requests a refresh. */ }
  return null;
}

export function takePendingPageRefresh(userId) {
  var record = readPendingPageRefresh();
  try { sessionStorage.removeItem(REFRESH_KEY); } catch (_) { /* Nothing to restore. */ }
  return record && String(record.userId) === String(userId) ? record : null;
}

export function restoreRefreshFilters(record) {
  if (!record || !record.directors) return;
  var filters = record.directors;
  APPSTATE.setDirectorsSearchTerm(typeof filters.searchTerm === 'string' ? filters.searchTerm : '');
  APPSTATE.setDirectorsSort(filters.sort);
  APPSTATE.setDirectorsFavoritesSort(filters.favoritesSort === 'name' ? 'name' : 'recent');
  APPSTATE.setDirectorsSegment(['all', 'mentors', 'favorites', 'ai'].includes(filters.segment) ? filters.segment : 'all');
  var input = document.getElementById('directorSearchInput');
  if (input) input.value = APPSTATE.getDirectors().searchTerm;
  var sort = document.getElementById('directorsSortSelect');
  if (sort) sort.value = APPSTATE.getDirectors().sort;
  document.querySelectorAll('#directorSegments [data-segment]').forEach(function (button) {
    button.classList.toggle('active', button.getAttribute('data-segment') === APPSTATE.getDirectors().segment);
  });
}

function showIndicator(text, distance, loading) {
  var indicator = document.getElementById('pullRefreshIndicator');
  if (!indicator) return;
  var header = document.querySelector('.header');
  indicator.style.top = (header && header.getBoundingClientRect().height ? header.getBoundingClientRect().bottom + 8 : 80) + 'px';
  indicator.style.setProperty('--pull-distance', Math.min(distance, 80) + 'px');
  indicator.style.setProperty('--pull-rotation', Math.min(distance * 4, 300) + 'deg');
  indicator.classList.toggle('is-loading', !!loading);
  indicator.hidden = false;
  indicator.querySelector('[data-pull-label]').textContent = text;
}

function hideIndicator() {
  gesture = null;
  var indicator = document.getElementById('pullRefreshIndicator');
  if (indicator) { indicator.hidden = true; indicator.classList.remove('is-loading'); }
}

export function finishPageRefresh() {
  busy = false;
  hideIndicator();
  document.documentElement.classList.remove('is-page-refreshing');
  try { sessionStorage.removeItem(REFRESH_KEY); } catch (_) { /* Storage may be blocked by the browser. */ }
}

function available(allowKeyboard) {
  var app = document.getElementById('app');
  return app && app.getAttribute('data-app-state') === 'app' &&
    !document.body.classList.contains('nav-sheet-open') && (allowKeyboard || !app.classList.contains('keyboard-open')) &&
    !document.querySelector('.modal-overlay, .notif-dropdown:not([hidden])');
}

function atTop(main) {
  return Math.max(window.scrollY || 0, (document.scrollingElement || {}).scrollTop || 0, main.scrollTop || 0) <= 1;
}

function nestedScroller(target, main) {
  for (var el = target; el && el !== main; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

async function reloadPage() {
  if (navigator.onLine === false) throw new Error('Нет подключения к интернету. Страница осталась открытой — попробуйте обновить позже.');
  var controller = new AbortController();
  var timeout = window.setTimeout(function () { controller.abort(); }, 8000);
  try {
    var response = await fetch('/health', { credentials: 'include', cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('server-unavailable');
  } catch (err) {
    throw new Error('Не удалось связаться с сервером. Проверьте интернет и попробуйте обновить ещё раз.', { cause: err });
  } finally {
    window.clearTimeout(timeout);
  }
  if (hasUnsavedChanges()) {
    var confirmed = await confirmDialog({
      title: 'Есть несохранённые изменения',
      message: 'Обновление страницы сбросит изменения в форме. Можно остаться и сначала сохранить их.',
      confirmText: 'Обновить страницу',
      cancelText: 'Остаться',
    });
    if (!confirmed) return false;
  }
  var state = APPSTATE.getDirectors();
  var user = API.getUser();
  if (!user) return false;
  sessionStorage.setItem(REFRESH_KEY, JSON.stringify({
    createdAt: Date.now(), userId: user.id,
    tabId: document.getElementById('mainContent').getAttribute('data-active-tab') || 'directors',
    directors: { searchTerm: state.searchTerm, sort: state.sort, favoritesSort: state.favoritesSort, segment: state.segment },
  }));
  window.location.reload();
  return true;
}

async function runRefresh() {
  if (busy || !API.isAuthed()) return;
  busy = true;
  gesture = null;
  showIndicator('Обновляем страницу…', 64, true);
  try {
    if (!await reloadPage()) { busy = false; hideIndicator(); }
  } catch (err) {
    busy = false;
    hideIndicator();
    notify(err.message || 'Не удалось обновить страницу. Попробуйте ещё раз.');
  }
}

export function initPullToRefresh() {
  if (bound) return;
  var main = document.getElementById('mainContent');
  if (!main) return;
  bound = true;
  rememberRefreshForms();
  if (readPendingPageRefresh()) {
    busy = true;
    document.documentElement.classList.add('is-page-refreshing');
    showIndicator('Обновляем страницу…', 64, true);
  }
  main.addEventListener('touchstart', function (event) {
    if (!busy) hideIndicator();
    if (busy || !window.matchMedia('(max-width: 767px)').matches || !available() || !atTop(main) || event.touches.length !== 1) return;
    var target = event.target;
    var touch = event.touches[0];
    if (touch.clientX < 32 || touch.clientX > window.innerWidth - 32 ||
      target.closest('input, textarea, select, button, a, [contenteditable="true"], .nav-sheet, .notif-dropdown') || nestedScroller(target, main)) return;
    gesture = { x: touch.clientX, y: touch.clientY, distance: 0, tabId: main.getAttribute('data-active-tab') };
  }, { passive: true });
  main.addEventListener('touchmove', function (event) {
    if (!gesture || busy) return;
    if (event.touches.length !== 1 || !available() || !atTop(main) || main.getAttribute('data-active-tab') !== gesture.tabId) { hideIndicator(); return; }
    var dx = event.touches[0].clientX - gesture.x;
    var dy = event.touches[0].clientY - gesture.y;
    if (dy < 0 || (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy))) { hideIndicator(); return; }
    if (dy < 10) return;
    if (!event.cancelable) { hideIndicator(); return; }
    event.preventDefault();
    gesture.distance = dy;
    showIndicator(dy >= THRESHOLD ? 'Отпустите для обновления' : 'Потяните вниз', dy * 0.5, false);
  }, { passive: false });
  main.addEventListener('touchend', function () {
    if (!gesture || busy) return;
    var refresh = gesture.distance >= THRESHOLD && available() && atTop(main);
    hideIndicator();
    if (refresh) runRefresh();
  }, { passive: true });
  main.addEventListener('touchcancel', function () { if (!busy) hideIndicator(); }, { passive: true });
  window.addEventListener('resize', function () { if (!busy) hideIndicator(); });
  var button = document.getElementById('refreshPageBtn');
  if (button) button.addEventListener('click', function () {
    var close = document.getElementById('moreSheetClose');
    if (close) close.click();
    if (available(true)) runRefresh();
  });
}
