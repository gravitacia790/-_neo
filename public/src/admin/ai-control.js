import { API } from '../api.js';
import { html, setHtml } from '../html.js';
import { confirmDialog } from '../utils.js';

const choices = [
  ['advice', 'Советы', 'В Яндекс уходит текущий вопрос без истории и профиля.'],
  ['plan', 'Планы развития', 'План строится по тексту запроса.'],
  ['index', 'Индексация профилей', 'Для подбора обрабатываются опыт, практики школы, навыки и сильные стороны. После включения обновите индекс.'],
  ['search', 'Поиск коллег', 'Запрос и выдержки из профессионального опыта используются для подбора. Нужна индексация.'],
];

export function bindAiControl(container) {
  const tab = container.querySelector('[data-admin-section="ai-control"]');
  const panel = container.querySelector('[data-admin-panel="ai-control"]');
  let pending = false;
  function render(state, note = '') {
    const allowed = state.allowed;
    const hint = state.topicsOnly ? 'Яндекс получает только типовую задачу по теме. Вопросы, история и профили остаются в Гравитации.' :
      !state.central ? 'Централизованный режим на сервере выключен. Действуют индивидуальные разрешения.' :
      !state.configured || !allowed.length ? 'Для запуска проверьте функции, ключи, версию условий и основание обработки на сервере.' :
        'Доступ для всех одобренных директоров, включая новых. Индивидуальные отказы сохраняются.';
    setHtml(panel, html`<div class="admin-ai">
      <h3>Яндекс AI</h3><p>${hint}</p>
      <p role="status">${note}</p>
      <fieldset><legend>Функции для директоров</legend>
        ${choices.map(([key, title, description]) => html`<label>
          <input type="checkbox" value="${key}"><span><strong>${title}</strong>${state.topicsOnly ?
            ({ advice: 'Общий совет по теме вопроса.', plan: 'План по выбранной теме.', index: 'Внешняя индексация недоступна.', search: 'Поиск по словам в опыте директоров и практиках школ на сервере Гравитации.' })[key] : description}</span>
        </label>`)}
      </fieldset>
      <div class="admin-ai-actions"><button type="button" class="save-btn" data-save>Применить</button>
        <button type="button" class="ghost-btn" data-stop>Выключить всё</button>
        <button type="button" class="ghost-btn" data-index>Обновить индекс</button></div>
    </div>`);
    const inputs = [...panel.querySelectorAll('input')];
    const index = inputs.find(el => el.value === 'index');
    const search = inputs.find(el => el.value === 'search');
    const message = panel.querySelector('[role="status"]');
    const save = panel.querySelector('[data-save]');
    const stop = panel.querySelector('[data-stop]');
    const rebuild = panel.querySelector('[data-index]');
    const selected = () => inputs.filter(el => el.checked).map(el => el.value);
    function sync() {
      search.disabled = (!state.topicsOnly && !index.checked) || !allowed.includes('search');
      if (search.disabled) search.checked = false;
      const changed = inputs.some(el => el.checked !== state.features.includes(el.value));
      save.disabled = !changed;
      rebuild.disabled = changed || !state.features.includes('index');
      stop.disabled = !state.central || !state.features.length;
    }
    inputs.forEach(el => {
      el.checked = state.features.includes(el.value);
      el.disabled = !allowed.includes(el.value);
      el.onchange = sync;
    });
    sync();
    async function update(features) {
      if (pending) return;
      if (features.length && !await confirmDialog({
        title: 'Применить настройки Яндекса?',
        message: state.topicsOnly ? 'Изменения затронут всех одобренных директоров. Профили и переписка остаются на сервере.' : 'Изменения затронут всех одобренных директоров. Проверьте, что для выбранных функций подтверждено основание обработки. Фильтр может пропустить личные сведения.',
        confirmText: 'Применить',
      })) return;
      pending = true;
      panel.inert = true;
      try {
        render(await API.saveAiControl(state.revision, features), features.length ? 'Настройки сохранены.' : 'Все функции выключены.');
      } catch (err) { message.textContent = err.message + ' Заново откройте вкладку.'; }
      finally { panel.inert = false; pending = false; }
    }
    save.onclick = () => update(selected());
    stop.onclick = () => update([]);
    rebuild.onclick = async () => {
      rebuild.disabled = true;
      message.textContent = 'Обновляем индекс…';
      try {
        const data = await API.reindexAllAi();
        message.textContent = 'В подборе ' + data.available + ' из ' + data.checked + ' проверенных профилей.';
      } catch (err) { message.textContent = err.message; }
      finally { sync(); }
    };
  }
  tab.addEventListener('click', async () => {
    if (pending) return;
    pending = true;
    panel.textContent = 'Загружаем настройки…';
    try { render(await API.aiControl()); }
    catch (err) { panel.textContent = err.message; }
    finally { pending = false; }
  });
}
