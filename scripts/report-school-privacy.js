// Read synthetic fixtures only. No database, keys, HTTP client or live mode.
const fs = require('node:fs');
const path = require('node:path');
const { redact } = require('../server/services/aiPrivacy');
const { mask, block, keep } = require('./ai-privacy-examples');

function escape(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const groups = [
  { id: 'mask', title: 'Замена данных', cases: mask },
  { id: 'block', title: 'Запрос остановлен', cases: block.map((text) => [text]) },
  { id: 'keep', title: 'Без изменений', cases: keep.map((text) => [text]) },
];

function examine(group, [input, forbidden, required]) {
  let result;
  try {
    result = redact(input);
  } catch (error) {
    if (error.code !== 'AI_PRIVACY_BLOCKED') throw error;
    result = null;
  }
  const pass =
    group === 'block'
      ? result === null
      : group === 'keep'
        ? result === input
        : result !== null && !forbidden.test(result) && result.includes(required) && redact(result) === result;
  return { input, result, pass };
}

const evaluated = groups.map((group) => ({ ...group, rows: group.cases.map((item) => examine(group.id, item)) }));
const all = evaluated.flatMap((g) => g.rows);
const passed = all.filter((r) => r.pass).length;
const date = new Date().toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });
const html = `<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Гравитация · Проверка фильтра ИИ</title>
<style>
*{box-sizing:border-box}html{scroll-padding-top:12px}body{margin:auto;max-width:1060px;padding:clamp(14px,4vw,48px);font:16px/1.55 system-ui;color:#23293b;background:#f7f6f2}
header{background:#472039;color:#fff;border-radius:20px;padding:clamp(20px,4vw,38px)}
h1{font:normal clamp(32px,5vw,50px)/1.12 Georgia,serif;letter-spacing:-.03em;margin:18px 0}
header p{max-width:750px;margin:10px 0 0}small{font-size:13px;font-weight:700;letter-spacing:.05em;color:#ffd8bd}
nav{display:flex;gap:10px;margin:18px 0;flex-wrap:wrap}
nav a{color:#472039;text-decoration:none;font-weight:600;background:white;padding:11px 15px;border-radius:10px;border:1px solid #ddd6d1}
nav a:hover,nav a:focus{background:#ffe9d7}a{color:#733851}
section{margin:34px 0}h2{font-size:23px;margin:0 0 14px}
article{display:grid;grid-template-columns:1fr 1fr;gap:2px;margin:8px 0;border:1px solid #e2ded8;border-radius:12px;overflow:hidden}
article div{padding:14px 17px;background:white;overflow-wrap:anywhere;min-width:0}article div+div{background:#e3f3ed}
#block article div+div{background:#faeadc}#keep article div+div{background:#eaf0fa}
article b{display:block;font-size:12px;letter-spacing:.04em;color:#5c5668;margin-bottom:5px}.fail{border:3px solid #b00028}
aside{padding:18px 20px;border:1px solid #ddd6d1;border-radius:15px;background:white}footer{margin-top:18px;font-size:14px}
@media(max-width:660px){article{grid-template-columns:1fr}}@media print{article{break-inside:avoid}nav,section>a{display:none}}
</style>
<header id="top"><small>ГРАВИТАЦИЯ · P2 · ${date}</small>
<h1>Что скрывает фильтр ИИ</h1>
<p>Результат совпал с ожиданиями в ${passed} из ${all.length} примеров. Все ситуации вымышлены. Проверка прошла на этом компьютере, без передачи в Яндекс.</p></header>
<nav>${evaluated.map((g) => `<a href="#${g.id}">${g.title} · ${g.rows.length}</a>`).join('')}</nav>
<aside>Справа показан результат общей обработки текста. В режиме совета вместо имени может появиться временная метка. Если модель повторит её без изменений, приложение вернёт имя в ответе автору. Весь запрос с дополнительным контекстом здесь не показан.</aside>
${evaluated
  .map(
    (g) => `<section id="${g.id}"><h2>${g.title} · ${g.rows.length}</h2>
${g.rows.map((r, i) => `<article class="${r.pass ? 'ok' : 'fail'}"><div><b>${i + 1}. Исходный текст</b>${escape(r.input)}</div><div><b>${r.pass ? 'Результат' : 'Требуется проверка'}</b>${r.result === null ? 'Отправка остановлена на сервере приложения.' : escape(r.result)}</div></article>`).join('')}
<a href="#top">К началу ↑</a></section>`
  )
  .join('')}
<footer>Результат относится к проверенным примерам. Одиночные имена, нестандартные сокращения и узнаваемые обстоятельства могут сохраниться. Правило о ребёнке иногда останавливает и общий вопрос. Эта проверка не подтверждает полное обезличивание.</footer></html>`;
const dir = path.resolve(__dirname, '../data/local');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'p2-school-privacy.html'), html);
console.log('School privacy checks:', passed, '/', all.length);
if (passed !== all.length) process.exitCode = 1;
