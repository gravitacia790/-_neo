import { formatAdminDate, getAudienceLabel, getEventStatusLabel, getMaterialCategoryLabel, uniqueSorted } from './logic.js';
import { getMaterialTypeLabel } from '../utils.js';
import { html as h, raw } from '../html.js';

export function getAdminSectionRegistry(data) {
  var pendingApplicationsCount = data.applications.filter(function (item) {
    return item.status === 'pending';
  }).length;
  return [
    { id: 'overview', label: 'Обзор', render: function () { return buildOverviewSection(data.overview, data); } },
    {
      id: 'applications',
      label: 'Заявки' + (pendingApplicationsCount ? ' (' + pendingApplicationsCount + ')' : ''),
      render: function () { return buildApplicationsSection(data.applications, data.registrationLinks || []); },
    },
    { id: 'engagement', label: 'Аналитика вовлечённости', render: () => h`<section class="admin-section engagement" data-admin-panel="engagement"></section>` },
    { id: 'directors', label: 'Директора', render: function () { return buildDirectorsSection(data.users); } },
    { id: 'events', label: 'Мероприятия', render: function () { return buildEventsSection(data.events); } },
    { id: 'registrations', label: 'Регистрации', render: function () { return buildRegistrationsSection(data.registrations); } },
    { id: 'materials', label: 'Материалы', render: function () { return buildMaterialsSection(data.materials, data.events); } },
    { id: 'broadcasts', label: 'Рассылки', render: function () { return buildBroadcastsSection(data.events, data.announcements, data.materials); } },
  ];
}

export function buildAdminTabs(sections) {
  return h`<div class="admin-tabs" id="adminTabs">${sections.map(function (section, index) {
    return h`<button class="admin-tab${index === 0 ? ' active' : ''}" data-admin-section="${section.id}">${section.label}</button>`;
  })}</div>`;
}

export function buildOverviewSection(overview, data) {
  var cards = [
    ['Директоров', overview.directors || 0],
    ['Активны за 7 дней', overview.activeDirectors7d || 0],
    ['Активны за 30 дней', overview.activeDirectors30d || 0],
    ['Не заходили >30 дней', overview.sleepingDirectors || 0],
    ['Ожидают решения', overview.pendingApplications || 0],
    ['Мероприятий', overview.events || 0],
    ['Регистраций', overview.registrations || 0],
    ['За 7 дней', overview.registrationsLast7Days || 0],
    ['Материалов', overview.materials || 0],
    ['Рассылок', overview.announcements || 0],
  ];
  return h`<section class="admin-section active" data-admin-panel="overview"><div class="admin-metric-grid">${cards.map(function (card) {
    return h`<div class="admin-metric"><span>${card[0]}</span><strong>${card[1]}</strong></div>`;
  })}</div>${buildTrends(data || {})}${buildTabViews(overview)}${buildOverviewLists(overview)}</section>`;
}

var TAB_LABELS = {
  directors: 'Директора',
  expert: 'Эксперт',
  gl: 'Гравитация лидерства',
  calendar: 'Календарь',
  profile: 'Профиль',
  school: 'Школа',
  events: 'События',
  internship: 'Стажировка',
  admin: 'Админ',
};

function buildTabViews(overview) {
  var views = (overview && overview.tabViews) || [];
  if (!views.length) {
    return h`<h3 class="section-label" style="margin-top:18px;">Просмотры разделов за 30 дней</h3><div class="admin-list-card"><div class="list-state">Пока нет данных о просмотрах. Появятся, когда директора начнут переходить по вкладкам.</div></div>`;
  }
  var max = views.reduce(function (m, v) { return Math.max(m, v.views); }, 1);
  return h`<h3 class="section-label" style="margin-top:18px;">Просмотры разделов за 30 дней</h3><div class="admin-list-card">${views.map(function (v) {
    var pct = Math.round((v.views / max) * 100);
    return h`<div style="margin:8px 0;"><div style="display:flex;justify-content:space-between;font-size:0.82rem;color:var(--charcoal);"><span>${TAB_LABELS[v.tab] || v.tab || '—'}</span><strong>${v.views}</strong></div><div style="height:6px;border-radius:4px;background:rgba(161,49,58,0.1);margin-top:4px;"><div style="height:6px;border-radius:4px;background:#a1313a;width:${pct}%;"></div></div></div>`;
  })}</div>`;
}

function bucketByDay(items, dateField, days) {
  var counts = new Array(days).fill(0);
  var now = new Date();
  var todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  (items || []).forEach(function (item) {
    var value = item && item[dateField];
    if (!value) return;
    var d = new Date(value);
    if (Number.isNaN(d.getTime())) return;
    var dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var idx = days - 1 - Math.round((todayStart - dayStart) / 86400000);
    if (idx >= 0 && idx < days) counts[idx] += 1;
  });
  return counts;
}

function buildSparkline(title, counts) {
  var total = counts.reduce(function (a, b) { return a + b; }, 0);
  var last7 = counts.slice(-7).reduce(function (a, b) { return a + b; }, 0);
  var max = Math.max.apply(null, counts.concat([1]));
  var w = 260;
  var hgt = 44;
  var step = counts.length > 1 ? w / (counts.length - 1) : 0;
  var pts = counts
    .map(function (c, i) {
      var x = Math.round(i * step);
      var y = Math.round(hgt - 4 - (c / max) * (hgt - 8));
      return x + ',' + y;
    })
    .join(' ');
  var svg =
    '<svg viewBox="0 0 ' + w + ' ' + hgt + '" preserveAspectRatio="none" width="100%" height="' + hgt + '" style="display:block;margin-top:8px;">' +
    '<polyline points="0,' + hgt + ' ' + pts + ' ' + w + ',' + hgt + '" fill="rgba(161,49,58,0.08)" stroke="none"/>' +
    '<polyline points="' + pts + '" fill="none" stroke="#a1313a" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>' +
    '</svg>';
  return h`<div class="admin-list-card"><strong>${title}</strong>${raw(svg)}<p style="margin:6px 0 0;">За 30 дней: ${total} · за 7 дней: ${last7}</p></div>`;
}

function buildTrends(data) {
  var sparks = [
    buildSparkline('Регистрации по дням', bucketByDay(data.registrations, 'registeredAt', 30)),
    buildSparkline('Новые директора', bucketByDay(data.users, 'createdAt', 30)),
    buildSparkline('Новые мероприятия', bucketByDay(data.events, 'createdAt', 30)),
  ];
  return h`<h3 class="section-label" style="margin-top:18px;">Тренды за 30 дней</h3><div class="admin-overview-lists">${sparks}</div>`;
}

export function buildApplicationsSection(applications, links) {
  var activeLinks = links.filter(function (link) { return !link.revokedAt; });
  var linkCards = activeLinks.map(function (link) {
    var url = new URL(link.path, window.location.origin).href;
    var count = link.registrationCount || 0;
    var limit = link.maxRegistrations;
    var status = limit != null && count >= limit ? 'Лимит исчерпан' : 'Принимает заявки';
    var usageLabel = link.verifyEmail ? 'Подтверждено регистраций' : 'Подано заявок';
    var usage = limit == null ? `${usageLabel}: ${count}, без лимита` : `${usageLabel}: ${count} из ${limit}`;
    return h`<div class="admin-list-card"><strong>Ссылка от ${formatAdminDate(link.createdAt)}</strong><p>${status}. ${usage}</p><small>${link.verifyEmail ? 'Подтверждение по почте' : 'Ручное одобрение'}</small><label class="registration-link-label">Ссылка для директоров<input class="registration-link-input" type="text" value="${url}" readonly></label><div class="admin-application-actions"><button class="ghost-btn copy-registration-link-btn" data-url="${url}">Копировать ссылку</button><button class="ghost-btn revoke-registration-link-btn" data-id="${link.id}">Закрыть ссылку</button></div></div>`;
  });
  var cards = applications.map(function (item) {
    var approved = item.status === 'approved';
    var statusLabel = approved ? 'Аккаунт создан' : item.status === 'rejected' ? 'Заявка отклонена' : 'Ожидает проверки';
    var sentLabel = item.usesChosenPassword ? 'Подтверждение отправлено на почту' : 'Письмо с логином и паролем отправлено';
    var mailLabel = item.deliveryStatus === 'sent' ? sentLabel
      : item.deliveryStatus === 'failed' ? 'Письмо не отправлено'
      : item.deliveryStatus === 'sending' ? 'Письмо отправляется'
      : item.emailVerifiedAt ? 'Почта подтверждена кодом'
      : approved ? 'Доступен вход с выбранным паролем' : '';
    var approveLabel = item.usesChosenPassword ? 'Создать аккаунт' : 'Создать аккаунт и отправить письмо';
    return h`<div class="admin-list-card admin-application-card"><strong>${item.name}</strong><p>${item.email}</p><small>${statusLabel} • ${formatAdminDate(item.createdAt)}</small>${mailLabel ? h`<p>${mailLabel}${item.credentialsSentAt ? ' • ' + formatAdminDate(item.credentialsSentAt) : ''}</p>` : ''}<small>${item.linkPath ? 'По ссылке: ' + new URL(item.linkPath, window.location.origin).href : 'Заявка из предыдущей версии'}</small><div class="admin-application-actions">${!approved ? h`<button class="save-btn approve-application-btn" data-id="${item.id}">${approveLabel}</button>${item.status !== 'rejected' ? h`<button class="ghost-btn reject-application-btn" data-id="${item.id}">Отклонить</button>` : ''}` : item.canRetryDelivery ? h`<button class="save-btn resend-credentials-btn" data-id="${item.id}">Повторить отправку письма</button>` : ''}</div></div>`;
  });
  return h`<section class="admin-section" data-admin-panel="applications">
    <h3 class="section-label">Приглашение директоров</h3>
    <form id="createRegistrationLinkForm" class="admin-form-card">
      <label class="registration-link-label" for="registrationLinkLimit">Максимум регистраций по ссылке</label>
      <input id="registrationLinkLimit" name="maxRegistrations" type="number" min="1" max="2147483647" step="1" placeholder="Без ограничения">
      <label class="registration-link-label"><input name="verifyEmail" type="checkbox" checked> Одобрять автоматически после подтверждения почты</label>
      <p>При подтверждении почты место занимает завершённая регистрация. При ручном одобрении место занимает каждая заявка.</p>
      <button class="save-btn" id="createRegistrationLinkBtn" type="submit">Сгенерировать ссылку</button>
    </form>
    <div class="admin-card-list">${linkCards}</div>
    <h3 class="section-label">Заявки и созданные аккаунты</h3>
    <div class="admin-card-list">${cards.length ? cards : h`<div class="list-state">Новых заявок нет. Направьте директорам ссылку для подачи данных.</div>`}</div>
  </section>`;
}

export function buildOverviewLists(overview) {
  var upcoming = overview.upcomingEvents || [];
  var top = overview.topEvents || [];
  return h`<div class="admin-overview-lists"><div class="admin-list-card"><strong>Ближайшие опубликованные мероприятия</strong>${
    upcoming.length
      ? h`<ul class="admin-mini-list">${upcoming.map(function (ev) {
          return h`<li><span>${ev.title}</span><small>${ev.date || 'Дата не указана'}</small></li>`;
        })}</ul>`
      : h`<p>Пока нет опубликованных мероприятий. Опубликуйте событие в разделе «Мероприятия».</p>`
  }</div><div class="admin-list-card"><strong>Топ мероприятий по регистрациям</strong>${
    top.length
      ? h`<ul class="admin-mini-list">${top.map(function (ev) {
          return h`<li><span>${ev.title}</span><small>Регистраций: ${ev.registrationsCount || 0}</small></li>`;
        })}</ul>`
      : h`<p>Регистраций пока нет. После первых записей здесь появится рейтинг мероприятий.</p>`
  }</div></div>`;
}

export function buildDirectorsSection(users) {
  var rows = users.length
    ? users.map(function (u) {
        var acts = (u.lastActivities || []).map(function (a) { return h`${a.description} (+${a.points})`; });
        var actsCell = acts.length ? raw(acts.map(String).join('<br>')) : '—';
        return h`<tr><td>${u.name}</td><td>${u.email}</td><td><strong>${u.totalScore}</strong></td><td>${u.public ? 'Да' : 'Нет'}</td><td><small>${actsCell}</small></td></tr>`;
      })
    : h`<tr><td colspan="5" class="list-state">Директора пока не зарегистрированы.</td></tr>`;
  return h`<section class="admin-section" data-admin-panel="directors"><h3 class="section-label">Рейтинг директоров</h3><div style="overflow-x:auto;"><table class="admin-table"><thead><tr><th>Директор</th><th>Email</th><th>Рейтинг</th><th>Публичный</th><th>Активности</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function buildEventsSection(events) {
  var rows = events.length
    ? events.map(function (ev) {
        return h`<tr><td>${ev.title}</td><td>${ev.date || '—'}</td><td>${getEventStatusLabel(ev.status)}</td><td>${ev.creator || '—'}${
          ev.creatorEmail ? h`<br><small>${ev.creatorEmail}</small>` : ''
        }</td><td>${ev.registrationsCount}</td><td>${ev.max || '—'}</td><td><button class="ghost-btn edit-event-btn" data-id="${ev.id}">Редактировать</button> <button class="ghost-btn view-participants-btn" data-event-key="event:${ev.id}">Участники</button> <button class="ghost-btn export-event-participants-btn" data-event-key="event:${ev.id}">CSV участников</button> <button class="ghost-btn archive-event-btn" data-id="${ev.id}">В архив</button></td></tr>`;
      })
    : h`<tr><td colspan="7" class="list-state">Мероприятий пока нет. Создайте первое событие в разделе «Мероприятия».</td></tr>`;
  return h`<section class="admin-section" data-admin-panel="events"><h3 class="section-label">Управление мероприятиями</h3><div class="admin-form-card"><input type="hidden" id="adminEventId"><div class="form-group"><label class="form-label">Название</label><input id="adminEventTitle" type="text"></div><div class="form-group"><label class="form-label">Дата и время</label><input id="adminEventDate" type="text" placeholder="Например: 2026-06-20 14:00"></div><div class="form-group"><label class="form-label">Описание</label><textarea id="adminEventDescription" rows="2"></textarea></div><div class="form-group"><label class="form-label">Максимум участников</label><input id="adminEventMax" type="number" min="1"></div><div class="form-group"><label class="form-label">Статус</label><select id="adminEventStatus"><option value="draft">Черновик</option><option value="published">Опубликовано</option><option value="archived">Архив</option></select></div><button class="save-btn" id="saveAdminEventBtn">Сохранить мероприятие</button><button class="ghost-btn" id="resetAdminEventBtn" style="margin-top:8px;">Очистить</button></div><div style="overflow-x:auto;"><table class="admin-table"><thead><tr><th>Название</th><th>Дата</th><th>Статус</th><th>Организатор</th><th>Регистраций</th><th>Максимум</th><th>Действия</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}

export function buildRegistrationsSection(registrations) {
  var sourceOptions = uniqueSorted(registrations.map(function (r) { return r.source; }));
  var eventOptions = uniqueSorted(registrations.map(function (r) { return r.eventTitle; }));
  var cityOptions = uniqueSorted(registrations.map(function (r) { return r.city; }).filter(Boolean));
  var option = function (v) { return h`<option value="${v}">${v}</option>`; };
  var filters = h`<section class="admin-section" data-admin-panel="registrations"><h3 class="section-label">Регистрации</h3><div class="admin-filter-row"><select id="registrationSourceFilter"><option value="">Все разделы</option>${sourceOptions.map(option)}</select><select id="registrationEventFilter"><option value="">Все мероприятия</option>${eventOptions.map(option)}</select><select id="registrationCityFilter"><option value="">Все города</option>${cityOptions.map(option)}</select><input id="registrationDateFromFilter" type="date" aria-label="Дата регистрации от"><input id="registrationDateToFilter" type="date" aria-label="Дата регистрации до"><input id="registrationEventKeyFilter" type="hidden"><button class="ghost-btn" id="resetRegistrationFiltersBtn">Сбросить</button></div><div class="admin-export-row"><button class="save-btn" id="exportRegistrationsBtn">Выгрузить текущую выборку CSV</button><span id="registrationsFilterSummary"></span></div>`;
  if (!registrations.length) {
    return h`${filters}<div class="list-state">Регистраций пока нет. Когда участники начнут записываться, здесь появится таблица и CSV-выгрузка.</div></section>`;
  }
  return h`${filters}<div style="overflow-x:auto;"><table class="admin-table"><thead><tr><th>Раздел</th><th>Мероприятие</th><th>Дата</th><th>Участник</th><th>Телефон</th><th>Школа</th><th>Город</th><th>Зарегистрировал</th><th>Действия</th></tr></thead><tbody id="adminRegistrationsBody"></tbody></table></div></section>`;
}

export function buildMaterialsSection(materials, events) {
  var eventOptions = h`<option value="">Без привязки</option>${events.map(function (ev) {
    return h`<option value="${String(ev.id)}">${ev.title}</option>`;
  })}`;
  var categoryOptions = uniqueSorted(materials.map(function (m) { return m.category; }));
  var typeOptions = uniqueSorted(materials.map(function (m) { return m.materialType; }));
  var form = h`<section class="admin-section" data-admin-panel="materials"><h3 class="section-label">События и материалы</h3><div class="admin-form-card"><input type="hidden" id="materialId"><div class="form-group"><label class="form-label">Название</label><input id="materialTitle" type="text"></div><div class="form-group"><label class="form-label">Описание</label><textarea id="materialDescription" rows="2"></textarea></div><div class="form-group"><label class="form-label">Ссылка (для текста в «Эксперте» выберите тип «Ссылка» и оставьте поле пустым)</label><input id="materialUrl" type="url" placeholder="https://..."></div><div class="form-group"><label class="form-label">Категория</label><select id="materialCategory"><option value="gl">Гравитация лидерства</option><option value="expert">Эксперт</option><option value="internship">Стажировка</option><option value="calendar">Календарь</option><option value="general">Общее</option></select></div><div class="form-group"><label class="form-label">Тип материала</label><select id="materialType"><option value="presentation">Презентация</option><option value="recording">Запись</option><option value="document">Документ</option><option value="link">Ссылка</option><option value="registration">Событие с внешней регистрацией</option></select></div><div class="form-group"><label class="form-label">Мероприятие</label><select id="materialEventId">${eventOptions}</select></div><div class="checkbox-label"><input type="checkbox" id="materialPublished" checked><label for="materialPublished">Опубликовано</label></div><button class="save-btn" id="saveMaterialBtn">Сохранить материал</button><button class="ghost-btn" id="resetMaterialBtn" style="margin-top:8px;">Очистить</button></div>`;
  if (!materials.length) {
    return h`${form}<div class="list-state">Материалов пока нет. Добавьте ссылку на презентацию, запись, документ или полезный ресурс.</div></section>`;
  }
  return h`${form}<div class="admin-filter-row"><select id="materialTypeFilter"><option value="">Все типы</option>${typeOptions.map(function (v) {
    return h`<option value="${v}">${getMaterialTypeLabel(v)}</option>`;
  })}</select><select id="materialCategoryFilter"><option value="">Все категории</option>${categoryOptions.map(function (v) {
    return h`<option value="${v}">${getMaterialCategoryLabel(v)}</option>`;
  })}</select><select id="materialEventFilter"><option value="">Все мероприятия</option>${eventOptions}</select><button class="ghost-btn" id="resetMaterialFiltersBtn">Сбросить</button></div><div class="admin-card-list" id="adminMaterialsList">${materials.map(buildAdminMaterialCard)}</div></section>`;
}

export function buildAdminMaterialCard(m) {
  return h`<div class="admin-list-card" data-material-id="${m.id}" data-material-type="${m.materialType || 'link'}" data-material-category="${m.category || 'general'}" data-material-event="${m.eventId || ''}"><span class="material-type-badge">${getMaterialTypeLabel(m.materialType)}</span><strong>${m.title}</strong><p>${m.description || 'Без описания'}</p><small>${getMaterialCategoryLabel(m.category)} • ${m.published ? 'Опубликовано' : 'Скрыто'}</small>${m.url ? h`<div><a href="${m.url}" target="_blank" rel="noopener">Открыть</a></div>` : ''}<button class="ghost-btn edit-material-btn" data-id="${m.id}">Редактировать</button> <button class="ghost-btn delete-material-btn" data-id="${m.id}">Удалить</button></div>`;
}

export function buildBroadcastsSection(events, announcements, materials = []) {
  const choices = [
    ...materials.filter(m => m.published && (['gl','expert'].includes(m.category) || events.some(e => e.status === 'published' && String(e.id) === m.eventId)))
      .map(m => h`<option value="m:${m.id}">${m.category === 'expert' ? 'Эксперт' : m.category === 'gl' ? 'ГЛ' : 'События'} · ${m.title} №${m.id}</option>`),
    ...events.filter(e => e.status === 'published').map(e => h`<option value="e:${e.id}">События · ${e.title} №${e.id}</option>`)
  ];
  var eventOptions = events.map(function (ev) {
    return h`<option value="event:${ev.id}">Участники: ${ev.title}</option>`;
  });
  return h`<section class="admin-section" data-admin-panel="broadcasts"><h3 class="section-label">Рассылка информации</h3><div class="admin-form-card"><div class="form-group"><label class="form-label">Публикация для перехода из уведомления</label><select aria-label="Публикация для рассылки" id="announcementPublication"><option value="">Без привязки к публикации</option>${choices}</select></div><div class="form-group"><label class="form-label">Заголовок</label><input id="announcementTitle" type="text"></div><div class="form-group"><label class="form-label">Текст</label><textarea id="announcementMessage" rows="3"></textarea></div><div class="form-group"><label class="form-label">Аудитория</label><select id="announcementAudience"><option value="all">Все пользователи</option><option value="directors">Все директора</option><option value="category:gl">Участники ГЛ</option><option value="category:internship">Участники стажировок</option><option value="category:calendar">Участники календарных событий</option>${eventOptions}</select></div><button class="save-btn" id="sendAnnouncementBtn">Отправить уведомление</button></div>${buildAnnouncementsHistory(announcements)}</section>`;
}

export function buildAnnouncementsHistory(announcements) {
  if (!announcements.length) {
    return h`<h3 class="section-label" style="margin-top:18px;">История рассылок</h3><div class="list-state">Рассылок пока нет</div>`;
  }
  return h`<h3 class="section-label" style="margin-top:18px;">История рассылок</h3><div class="admin-card-list">${announcements.map(function (item) {
    return h`<div class="admin-list-card"><strong>${item.title}</strong><p>${item.message}</p><small>Аудитория: ${getAudienceLabel(item.audience)} • Получателей: ${item.recipientCount || 0}${
      item.createdBy ? ' • Автор: ' + item.createdBy : ''
    }${item.sentAt ? ' • Отправлено: ' + formatAdminDate(item.sentAt) : ''}</small></div>`;
  })}</div>`;
}

export function bindAdminTabs(container) {
  var tabs = Array.prototype.slice.call(container.querySelectorAll('.admin-tab'));
  var panels = Array.prototype.slice.call(container.querySelectorAll('.admin-section'));
  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      var target = tab.getAttribute('data-admin-section');
      tabs.forEach(function (item) { item.classList.toggle('active', item === tab); });
      panels.forEach(function (panel) {
        panel.classList.toggle('active', panel.getAttribute('data-admin-panel') === target);
      });
    });
  });
}
