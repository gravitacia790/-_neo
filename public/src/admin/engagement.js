import { API } from '../api.js';
import { html as h } from '../html.js';

const sections = { gl: 'ГЛ', expert: 'Эксперт', events: 'События', calendar: 'Календарь' };
const labels = {
  visit: 'Посетили раздел', view: 'Увидели карточку', link: 'Открыли ссылку', expand: 'Раскрыли текст',
  start: 'Начали запись', book: 'Оформили запись', cancel: 'Записи отменены', active: 'Действующие записи',
  recipient: 'Адресаты', notice: 'Перешли из уведомления'
};
const date = value => new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' });
const day = offset => new Date(Date.now() + 10800000 - offset * 86400000).toISOString().slice(0,10);
const percent = (a,b) => b ? (100*a/b).toLocaleString('ru-RU',{maximumFractionDigits:1}) + '%' : '—';

function metric(item, id, label = labels[id]) {
  const count = item.metrics[id] || { users: 0, total: 0 };
  const bookings = ['book','cancel','active'].includes(id);
  return h`<button type="button" data-stat="${id}" data-key="${item.key}" ${count.users ? '' : 'disabled'}>
    <span>${label}</span><b>${count.users}</b>
    <small>${id === 'recipient' ? 'директоров' : bookings ? 'записей' : id === 'visit' ? 'открытий' : 'всего'}${id === 'recipient' ? '' : ' · ' + count.total}</small>
  </button>`;
}

function publication(p, campaign, available, section) {
  const event = p.type === 'event';
  const external = p.type === 'registration';
  const views = p.metrics.view?.users || 0;
  const action = event ? 'start' : p.type === 'article' ? 'expand' : 'link';
  const heading = p.sections.map(s => sections[s]).join(' / ');
  return h`<article class="admin-list-card eng-item" data-report-key="${p.key}">
    <small>${heading} · №${p.key.slice(2)} · ${date(p.created)}${p.active ? '' : ' · Скрыто или в архиве'}</small>
    <h4>${p.title}</h4>
    <div class="eng-metrics">
      ${campaign ? metric(p,'recipient') : ''}
      ${available ? metric(p,'view') : ''}
      ${available && (campaign || p.metrics.notice) ? metric(p,'notice') : ''}
      ${available && (p.expandable || p.metrics.expand) && (!section || section === 'expert') ? metric(p,'expand') : ''}
      ${available && (!event && p.type !== 'article' || p.metrics.link) ? metric(p,'link',external ? 'Нажали «Зарегистрироваться»' : labels.link) : ''}
      ${available && event ? metric(p,'start') : ''}
      ${event ? [metric(p,'book'), available ? metric(p,'cancel') : '', metric(p,'active')] : ''}
    </div>
    ${available && campaign ? h`<p>Охват адресатов · ${percent(views,p.metrics.recipient?.users)} · Из уведомления · ${percent(p.metrics.notice?.users || 0,p.metrics.recipient?.users)}</p>` : ''}
    ${available && views && (action !== 'expand' || p.expandable) ? h`<p>${action === 'start' ? 'Начали запись' : action === 'expand' ? 'Раскрыли текст' : 'Нажали на ссылку'} · ${percent(p.metrics[action]?.users || 0,views)} от увидевших</p>` : ''}
    ${external ? h`<p>Регистрацию подтверждает внешний организатор. Здесь видны только нажатия.</p>` : ''}
    ${event ? h`<p>Записи учитываются по всем каналам. Указаны директора, оформившие записи, в том числе за сотрудников. Остаток мест в отчёт не входит.</p>` : ''}
    ${p.active && !campaign ? h`<button class="ghost-btn" data-send="${p.key}">Подготовить рассылку</button>` : ''}
  </article>`;
}

function controls() {
  return h`<h3 class="section-label">Аналитика вовлечённости</h3>
    <div class="admin-form-card eng-filters">
      <label>Раздел<select id="engSection"><option value="">Все разделы</option>
        <option value="gl">ГЛ</option><option value="expert">Эксперт</option><option value="events">События</option></select></label>
      <label>Период<select id="engPeriod"><option value="1">Сегодня</option><option value="7">7 дней</option>
        <option value="30" selected>30 дней</option><option value="all">Всё время</option><option value="custom">Выбрать даты</option></select></label>
      <label hidden>С<input id="engFrom" type="date" value="${day(6)}"></label>
      <label hidden>По<input id="engTo" type="date" value="${day(0)}"></label>
      <label class="eng-campaign">После рассылки<select id="engCampaign"><option value="">Без фильтра по рассылке</option></select></label>
      <button class="save-btn" data-refresh>Обновить</button>
    </div>
    <div class="eng-output" aria-live="polite"></div>`;
}

export function bindEngagement(container) {
  const panel = container.querySelector('[data-admin-panel="engagement"]');
  panel.innerHTML = controls();
  const find = s => panel.querySelector(s);
  const section = find('#engSection');
  const period = find('#engPeriod');
  const campaign = find('#engCampaign');
  const output = find('.eng-output');
  let version = 0;
  let report;
  let filters;
  function params() {
    if (campaign.value) return { campaign: campaign.value };
    const result = section.value ? { section: section.value } : {};
    if (period.value === 'custom') {
      result.from = find('#engFrom').value;
      result.to = find('#engTo').value;
    } else if (period.value !== 'all') result.from = day(Number(period.value)-1);
    return result;
  }
  async function load() {
    const id = ++version;
    filters = params();
    for (const field of [section,period]) field.disabled = !!filters.campaign;
    for (const field of panel.querySelectorAll('input')) field.parentNode.hidden = !!filters.campaign || period.value !== 'custom';
    output.textContent = 'Загрузка статистики…';
    try {
      const data = await API.engagement(filters);
      if (id !== version) return;
      report = data;
      campaign.innerHTML = h`<option value="">Без фильтра по рассылке</option>${data.campaigns.map(c =>
        h`<option value="${c.id}">${date(c.sent_at)} · ${c.title} №${c.id}</option>`)}`;
      campaign.value = filters.campaign || '';
      const available = data.end > data.since;
      output.innerHTML = h`<p>${data.start ? date(data.start) : 'Всё время'} — ${date(data.end)} мск</p>
        ${filters.campaign ? h`<p>Только директора из этой рассылки. Увидеть карточку можно и без перехода из уведомления.</p>` :
          h`<div class="eng-metrics eng-tabs">${data.tabs.filter(tab => !filters.section || tab.key === filters.section)
            .map(tab => metric(tab,'visit',sections[tab.key]))}</div>`}
        <p>Крупным числом показаны уникальные директора. Нажмите на показатель, чтобы открыть список.</p>
        <p>${available ? 'Показы, нажатия и отмены учитываются с ' + date(data.since) + ' мск. Показ не означает прочтение.' : 'В этот период данные о показах, нажатиях и отменах не собирались.'}</p>
        <h3 class="section-label">Публикации · ${data.publications.length}</h3>
        ${data.publications.length ? data.publications.map(p => publication(p,filters.campaign,available,filters.section)) : h`<p>Публикаций за этот период нет.</p>`}`;
    } catch (err) {
      if (id === version) output.textContent = err.message || 'Не удалось загрузить отчёт.';
    }
  }
  async function details(button) {
    const { key, stat } = button.dataset;
    const box = button.closest('.eng-metrics');
    const previous = find('.eng-people');
    if (previous) previous.remove();
    const region = document.createElement('div');
    region.className = 'eng-people';
    region.textContent = 'Загрузка списка…';
    box.after(region);
    try {
      const { people } = await API.engagement({ ...filters, key, metric: stat });
      region.innerHTML = h`<button class="ghost-btn" data-close>Закрыть список</button>
        <h4>${sections[key] || report.publications.find(p => p.key === key)?.title} · ${labels[stat]}</h4>
        <div class="eng-scroll"><table class="admin-table"><thead><tr><th>Директор</th><th>Первый раз</th><th>Последний раз</th><th>Всего</th></tr></thead>
          <tbody>${people.map(p => h`<tr><td>${p.name}</td><td>${date(p.first)}</td><td>${p.total > 1 ? date(p.last) : '—'}</td><td>${p.total}</td></tr>`)}</tbody>
        </table></div>`;
      region.querySelector('[data-close]').onclick = () => { region.remove(); button.focus(); };
      region.scrollIntoView({ block: 'nearest' });
    } catch (err) { region.textContent = err.message; }
  }
  container.querySelector('[data-admin-section="engagement"]').addEventListener('click', load);
  panel.addEventListener('change', load);
  panel.addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-refresh')) load();
    if (button.dataset.stat) details(button);
    if (button.dataset.send) {
      const select = container.querySelector('#announcementPublication');
      select.value = button.dataset.send;
      if (!select.value) return;
      container.querySelector('[data-admin-section="broadcasts"]').click();
      const title = container.querySelector('#announcementTitle');
      if (!title.value) title.value = report.publications.find(p => p.key === select.value).title.slice(0,200);
      title.focus();
    }
  });
}
