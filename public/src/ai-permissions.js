import { API } from './api.js';
import { html, setHtml } from './html.js';

function itemView(item, revision) {
  const status = item.active ? 'Разрешено' : item.stored ? 'Условия изменились' : 'Нет разрешения';
  return html`<section data-purpose="${item.purpose}">
    <h4>${item.title}</h4>
    <p>${item.description}</p>
    <strong>${status}${item.available ? '' : ' · Функция отключена'}</strong>
    ${!item.active && item.available && revision ? html`
      <label><input type="checkbox"> Принимаю условия для функции «${item.title}»</label>
      <button type="button" data-action="allow" disabled>Разрешить</button>` : ''}
    ${item.stored ? html`<button type="button" data-action="revoke">Отозвать разрешение</button>` : ''}
    ${item.active && item.available && item.purpose === 'index' ? html`<button type="button" data-action="index">Обновить профиль в поиске</button>` : ''}
  </section>`;
}

export function bindAiPermissions(settings) {
  const list = settings.querySelector('.ai-permission-items');
  const status = settings.querySelector('[role="status"]');
  let pending = false;
  let revision;
  async function load() {
    const data = await API.aiPermissions();
    revision = data.revision;
    setHtml(list, html`<p>Выберите, для каких функций передавать данные в Яндекс AI Studio. Настройки применяются сразу, отдельно от сохранения профиля. Не указывайте контакты и данные учеников. Фильтр может пропустить личные сведения.</p>
      ${revision ? html`<h4>Условия · ${data.version}</h4><p class="ai-terms">${data.terms}</p>`
        : html`<p>Новые разрешения пока недоступны.</p>`}
      <p>Отзыв остановит новые запросы для выбранной функции. Уже переданные данные и история чатов сохранятся. При отказе от участия в подборе удалится ваш поисковый индекс ИИ.</p>
      ${data.items.map(item => itemView(item, revision))}`);
  }
  settings.ontoggle = async () => {
    if (!settings.open) {
      list.replaceChildren();
      return;
    }
    if (pending) return;
    pending = true;
    list.replaceChildren();
    status.textContent = 'Загружаем разрешения…';
    try {
      await load();
      status.textContent = '';
      list.scrollTop = 0;
    } catch {
      status.textContent = 'Не удалось загрузить разрешения. Откройте настройки заново.';
    } finally { pending = false; }
  };
  list.onchange = event => {
    if (event.target.type === 'checkbox') {
      event.target.closest('section').querySelector('[data-action="allow"]').disabled = !event.target.checked;
    }
  };
  list.onclick = async event => {
    const button = event.target.closest('button[data-action]');
    if (!button || pending) return;
    const section = button.closest('section');
    const purpose = section.dataset.purpose;
    const action = button.dataset.action;
    if (action === 'allow' && !section.querySelector('input').checked) return;
    pending = true;
    list.inert = true;
    status.textContent = 'Обновляем…';
    try {
      let result = 'Разрешение отозвано.';
      if (action === 'revoke') await API.revokeAi(purpose);
      else {
        if (action === 'allow') await API.allowAi(purpose, revision);
        result = 'Разрешение сохранено.';
        if (purpose === 'index') {
          try {
            const data = await API.updateMyAiIndex();
            result = data.indexed || data.unchanged ? 'Профиль доступен в подборе.' : 'Профиль не добавлен. Проверьте заполнение опыта.';
          } catch { result = 'Не удалось обновить профиль в поиске. Повторите обновление.'; }
        }
      }
      await load();
      status.textContent = result;
      settings.scrollIntoView({ block: 'start' });
    } catch (error) {
      list.replaceChildren();
      status.textContent = (error.message || 'Не удалось проверить состояние.') + ' Откройте настройки заново.';
    } finally {
      pending = false;
      list.inert = false;
    }
  };
}
