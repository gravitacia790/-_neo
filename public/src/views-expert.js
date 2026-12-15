import { API } from './api.js';
import { html as h, nl2br } from './html.js';

let revision = 0;
export function renderExpertView() {
  const el = document.getElementById('expert');
  if (!el) return;
  const current = ++revision;
  const heading = h`<h2 class="tab-title">Экспертное мнение</h2><p class="eng-note">Администратор видит, кто открывал раздел, какие карточки появлялись на экране и на какие ссылки и кнопки нажимали.</p>`;
  el.innerHTML = h`${heading}<div class="skeleton skeleton-card"></div>`;
  return API.getMaterials('expert').then(({ materials }) => {
    if (current !== revision) return;
    el.innerHTML = h`${heading}${materials.length ? materials.map(m => {
      const long = m.description.length > 240;
      const registration = m.materialType === 'registration';
      return h`<article class="expert-card" data-publication="m:${m.id}">
        <h3>${m.title}</h3>
        ${long ? h`<p>${m.description.slice(0,240)}…</p><details><summary>Читать полностью</summary><p>${nl2br(m.description)}</p></details>` : h`<p>${nl2br(m.description)}</p>`}
        ${m.url ? h`<a class="save-btn" target="_blank" rel="noopener noreferrer" href="${m.url}">${registration ? 'Зарегистрироваться' : 'Открыть материал'}</a>` : ''}
      </article>`;
    }) : h`<p>Публикаций пока нет.</p>`}`;
  }).catch(() => {
    if (current !== revision) return;
    el.innerHTML = h`${heading}<button class="ghost-btn">Повторить загрузку</button>`;
    el.querySelector('button').onclick = renderExpertView;
  });
}
