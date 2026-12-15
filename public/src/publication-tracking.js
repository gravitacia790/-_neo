import { API } from './api.js';

let stop = () => {};
export function observePublications(section, opts) {
  stop();
  if (!['gl','expert','events','calendar'].includes(section)) return;
  const root = section === 'calendar' ? document.body : document.getElementById(section);
  if (!root) return;
  const user = API.getUser();
  const seen = new Set();
  const timers = new Map();
  let target = opts.publication;
  let queue = [];
  let flushTimer;
  function flush() {
    clearTimeout(flushTimer);
    if (API.getUser()?.id !== user?.id) queue = [];
    while (queue.length) API.trackPublications(queue.splice(0,50));
  }
  function record(key, action, announcement) {
    if (user?.role !== 'director' || user.id !== API.getUser()?.id) return;
    queue.push({ key, section, action, announcement });
    if (action !== 'view') flush();
    else if (queue.length === 1) flushTimer = setTimeout(flush, 60);
  }
  function show(card) {
    const key = card.dataset.publication;
    if (!seen.has(key)) {
      seen.add(key);
      record(key, 'view');
    }
  }
  function click(e) {
    if (e.type === 'auxclick' && e.button !== 1) return;
    const card = e.target.closest('[data-publication]');
    if (!card || (section === 'calendar' && !card.closest('#calDetailModal'))) return;
    const control = e.target.closest('a,summary,[data-action="reg"],.cal-register-btn');
    if (!control || control.disabled || (control.tagName === 'SUMMARY' && control.parentElement.open)) return;
    show(card);
    const action = control.tagName === 'A' ? 'link' : control.tagName === 'SUMMARY' ? 'expand' : 'start';
    record(card.dataset.publication, action);
  }
  function clear(el) {
    clearTimeout(timers.get(el));
    timers.delete(el);
  }
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    for (const entry of entries) {
      const el = entry.target;
      clear(el);
      if (document.hidden || entry.intersectionRatio < 0.5) continue;
      timers.set(el, setTimeout(() => {
        clear(el);
        const card = el.closest('[data-publication]');
        if (card && el.isConnected && !document.hidden && el.getClientRects().length) show(card);
      }, 1000));
    }
  }, { threshold: [0, 0.5] });
  const selector = section === 'calendar' ? '#calDetailModal [data-publication]' : '[data-publication]';
  function scan() {
    for (const card of root.querySelectorAll(selector)) {
      const key = card.dataset.publication;
      if (key === target) {
        target = null;
        card.classList.add('publication-target');
        card.tabIndex = -1;
        card.focus({ preventScroll: true });
        card.scrollIntoView({ block: 'start' });
        record(key,'notice',opts.announcement);
      }
      if (!seen.has(key)) observer?.observe(card.querySelector('h3,h4,strong,.cal-detail-title') || card);
    }
  }
  function visibility() {
    observer?.disconnect();
    timers.forEach((_,el) => clear(el));
    if (document.hidden) flush();
    else scan();
  }
  const changes = new MutationObserver(scan);
  changes.observe(root, { childList: true, subtree: true });
  root.addEventListener('click', click, true);
  root.addEventListener('auxclick', click, true);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', flush);
  scan();
  stop = () => {
    changes.disconnect();
    observer?.disconnect();
    timers.forEach((_,el) => clear(el));
    root.removeEventListener('click', click, true);
    root.removeEventListener('auxclick', click, true);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', flush);
    flush();
    stop = () => {};
  };
}
