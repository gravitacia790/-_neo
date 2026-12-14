const fs = require('node:fs');
const path = require('node:path');

const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function report({ samples, calls, localAnswer, live }) {
  const text = calls.map((c) => c.input);
  const after = (i, label) => text[i].slice(text[i].lastIndexOf(label) + label.length).trim();
  const pair = (left, right, a, b) =>
    `<div class="pair"><div><b>${a}</b><p>${escape(left)}</p></div><div><b>${b}</b><p>${escape(right)}</p></div></div>`;
  function row(n, title, left, right) {
    return `<section><h2><i>${n}</i>${title}</h2>${pair(left, right, 'Исходный текст', 'После обработки')}</section>`;
  }
  const stages = [
    'Индекс профиля',
    'Задача для подбора коллег',
    'Вектор запроса',
    'Оценка опыта кандидатов',
    'Совет с контекстом и историей',
    'План развития',
  ];
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>Гравитация · Проверка защиты данных</title>
  <style>
  *{box-sizing:border-box}body{background:#f7f5f0;color:#242936;margin:0;font:16px/1.55 system-ui,sans-serif}
  main{max-width:1080px;margin:auto;padding:40px 22px 72px}header{color:#fff9ef;background:#522137;border-radius:22px;padding:clamp(20px,4vw,46px)}
  h1,h2{line-height:1.15;letter-spacing:-.035em}h1{font:normal clamp(32px,5vw,52px)/1.08 Georgia,serif;margin:18px 0}
  h2{font-size:22px;margin:32px 0 16px}i,b,small{font:700 13px/1.5 system-ui,sans-serif;letter-spacing:.04em}i{color:#9d3554;margin-right:12px}
  .pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}.pair>div,details,aside{background:white;border-radius:14px;padding:20px;border:1px solid #e7e3dc;min-width:0}
  .pair>div+div{background:#e8f4ef;border-color:#cce3db}.pair p,pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0 0}
  b{color:#902d47}.pair>div+div b{color:#116654}small{color:#fdd7b7}header p{max-width:760px;margin-bottom:0}
  aside{margin:20px 0}details{margin:8px 0;padding:14px 18px}summary{font-weight:600;cursor:pointer}pre{font:14px/1.55 monospace}
  section{break-inside:avoid}footer{margin-top:24px;color:#515967;font-size:14px}@media(max-width:680px){.pair{grid-template-columns:1fr}main{padding:16px 12px 40px}}
  </style><main>
  <header><small>ГРАВИТАЦИЯ &nbsp; / &nbsp; B6 &nbsp; / &nbsp; ${new Date().toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}</small>
  <h1>Что видит Яндекс</h1>
  <p>${live ? 'Все шесть запросов получили HTTP 200 от Yandex AI Studio.' : 'Учебный прогон без сети. Ответы смоделированы.'} Один вопрос остановлен до отправки. Все люди, организации и контакты в примерах вымышлены.</p></header>
  ${row('01', 'Анкета коллеги', samples.profile, text[0])}
  ${row('02', 'Поиск по опыту', samples.search, after(1, 'Запрос: '))}
  ${row('03', 'Предыдущее сообщение', samples.history, after(4, 'История разговора:').split('Ответь на последнее')[0].trim())}
  ${row('04', 'Вопрос директора', samples.advice, after(4, 'Ответь на последнее сообщение директора:'))}
  <h2>Как имя вернулось в ответ</h2>
  ${pair(calls[4].answer.split('\n')[0], localAnswer.split('\n')[0], 'Первая строка ответа модели', 'После подстановки на сервере')}
  <p>Временная метка действует для одного вопроса. Контакты и номер школы не восстанавливаются.</p>
  ${row('05', 'Трек развития', samples.plan, after(5, 'Запрос директора:'))}
  ${row('06', 'Запрос об ученике', samples.blocked, 'Отправка остановлена. Вопрос также исключён из контекста старого диалога.')}
  <h2>Полный текст шести запросов</h2><p>Сохранено поле input непосредственно перед отправкой. Здесь нет ключей, заголовков или идентификаторов облачного каталога.</p>
  ${calls.map((c, i) => `<details><summary>${i + 1}. ${stages[i]} · ${live ? 'HTTP ' + c.status : 'имитация'}</summary><pre>${escape(c.input)}</pre></details>`).join('')}
  <details><summary>Ответ модели до подстановки имени</summary><pre>${escape(calls[4].answer)}</pre></details>
  <aside><b>Ограничения</b><br>Проверка показывает конкретные примеры. Правила могут пропустить имя, нестандартный адрес или узнаваемые детали ситуации. Упоминание ребёнка в единственном числе может остановить даже общий вопрос. Исходная переписка хранится в приложении.</aside>
  <footer>Отчёт создан из исходящих запросов приложения и ответов сервиса. Журналы на стороне провайдера не проверялись.</footer></main></html>`;
}
function writeReport(data) {
  const file = path.join(__dirname, '../data/local', data.live ? 'privacy-live.html' : 'privacy-offline.html');
  fs.writeFileSync(file, report(data));
}
module.exports = { writeReport };
