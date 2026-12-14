const { randomBytes } = require('node:crypto');

// Do not include the rejected input in the exception or in operational logs.
function blocked() {
  return Object.assign(
    new Error(
      'Запрос не отправлен. Уберите сведения о конкретном ребёнке, медицинские данные, реквизиты документов, пароли и коды доступа.'
    ),
    {
      status: 422,
      code: 'AI_PRIVACY_BLOCKED',
    }
  );
}

function normalize(value) {
  if (typeof value !== 'string') throw blocked();
  return value
    .normalize('NFC')
    .replace(/\p{Cf}/gu, '')
    .replace(/[\t\p{Zs}]/gu, ' ')
    .replace(/[\u2010\u2011\u2212]/gu, '-')
    .replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 65296));
}

function checkSensitive(text) {
  // Use Russian endings rather than word boundaries, which do not cover Cyrillic in JS.
  const child =
    /(?<!\p{L})(?:ученик(?:а|у|ом|е)?|учениц(?:а|ы|у|е|ей|ею)|(?:школьни|(?:перво|второ|третье|четверто|пяти|шести|семи|восьми|девяти|десяти|одиннадцати)классни)(?:к(?:а|у|ом|е)?|ц(?:а|у|ы|е|ей))|реб[её]н(?:ок|ка|ку|ком|ке)|мальчик(?:а|у|ом|е)?|девочк(?:а|и|у|е|ой)|несовершеннолетн(?:ий|яя|его|ей|ему|юю|им|ем)|(?:учащ|обучающ)(?:ийся|аяся|егося|ейся|уюся|емуся|имся|емся))(?!\p{L})/iu;
  const sensitive =
    /(?<!\p{L})(?:снилс|паспорт(?:а|ные данные)?(?! +проекта(?!\p{L}))|дат[ауы] рождения|диагноз(?:а|ом|е)?|медицинск(?:ая карта|ой карты)|парол[ья]|код (?:доступа|входа|из смс)|api[_ -]?key|токен доступа)(?!\p{L})/iu;
  const classLetter = /(?<![\p{L}\d])(?:[1-9]|1[01])(?:[А-ЯЁа-яё]| *[«„"][А-ЯЁа-яё][»“"]| +[А-ЯЁ])(?![\p{L}\d])/u;
  if (
    classLetter.test(text.replace(school, '[ОРГАНИЗАЦИЯ]')) ||
    child.test(text) ||
    sensitive.test(text) ||
    /(?<!\d)\d{3}-\d{3}-\d{3}[ -]\d{2}(?!\d)/u.test(text)
  )
    throw blocked();
}

const fullName =
  /(?<![\p{L}_])(?!(?:Коллега|Директор|Учитель|Педагог|Завучу|Завуча|Попроси|Составь|Пригласи|Напиши|Помоги|Для|От|Как|Завуч) +)(?:[А-ЯЁ][а-яё]{1,35}(?:-[А-ЯЁ][а-яё]{1,35})? +){1,3}[А-ЯЁ][а-яё]{1,35}(?:-[А-ЯЁ][а-яё]{1,35})?(?![\p{L}_])/gu;
const leadingInitials = /(?<!\p{L})(?:[А-ЯЁ]\. *){1,2}[А-ЯЁ][а-яё]{1,35}(?:-[А-ЯЁ][а-яё]+)?(?!\p{L})/gu;
const initials =
  /(?<!\p{L})(?!(?:Коллега|Директор|Учитель|Педагог|Завуч|Пригласи|Напиши|Для|От|Как|Составь|Помоги) +)[А-ЯЁ][а-яё]{1,35}(?:-[А-ЯЁ][а-яё]+)? +(?:[А-ЯЁ]\. *)?[А-ЯЁ]\.(?!\p{L})/gu;

// School names, including the dedication, must not become reversible person aliases.
const school =
  /(?<!\p{L})(?:(?:мбоу|маоу|гбоу|моу|аноо|гкоу|мкоу) +)?(?:(?:средн(?:яя|ей|юю) +)?(?:общеобразовательн(?:ая|ой|ую) +)?школ(?:а|ы|е|у|ой)|сош|лице(?:й|я|ю|е|ем)|гимнази(?:я|и|ю|ей)|детский сад|образовательный центр|мбоу|маоу|гбоу|моу|мкоу|гкоу)(?: *(?:№|N|номер|#))? *(?:\d{1,6}[а-яё]?(?: +[«“"][^»”"\n]{1,110}[»”"])?|[«“"][^»”"\n]{1,110}[»”"]|(?=имени |им\.))/giu;
const dedication = /(\[ОРГАНИЗАЦИЯ\]) *(?:имени|им\.) *(?:[А-ЯЁ]\. *){0,2}[А-ЯЁ][а-яё-]+(?: +[А-ЯЁ][а-яё-]+){0,2}/gu;
const introducedName =
  /(?<!\p{L})((?:[Вв]ед[её]т|[Мм]одератор(?: форума| встречи)?|[Кк]оординатор|[Вв]едущ(?:ий|ая)|[Сс]пикер|[Пп]ригласи(?:те)?) +(?:[—–-] +)?)([А-ЯЁ][а-яё]{1,35})(?![\p{L}-])/gu;
const titledPerson =
  /(?<!\p{L})((?:[Дд]иректор|[Уу]чител[ьяю]|[Пп]едагог|[Зз]авуч|[Кк]оллег[аиуе]|[Нн]аставник|[Зз]аместител[ьяю])(?:а|у|ом|е)? +)([А-ЯЁ][а-яё]{1,35}(?:-[А-ЯЁ][а-яё]{1,35})?)(?!\p{L})/gu;
// Restrict single-surname guesses to a cue. Do not mask ordinary words like «наставников».
const surname =
  /(?<!\p{L})((?:[Сс]|[Сс]о|[Кк]|[Оо]т|[Уу]|[Дд]ля|[Оо]|[Пп]исьмо|[Пп]рактик[ауеи]|[Оо]пыт(?:а|е|ом)?|[Пп]ригласи(?:те)?|[Пп]опроси|[Бб]лагодарю) +)([А-ЯЁ][а-яё-]{1,30}(?:(?:ов|ев|ёв|ин|ын)(?:а|у|ым|е|ой|ою|ы|ых|ыми)?|(?:ск|цк)(?:ий|ого|ому|им|ом|ая|ой|ую)|енко|ук|ич))(?!\p{L})/gu;

// No contact, identifier or location is reversible. Only explicit names from
// the current user's own question may have a short-lived local alias.
function redact(value, person = () => '[ЧЕЛОВЕК]') {
  const text = normalize(value);
  checkSensitive(text);
  return text
    .replace(/(?:https?:\/\/|www\.|t\.me\/|max\.ru\/)[^\s<>"\\]+/giu, '[ССЫЛКА]')
    .replace(/[\p{L}\p{N}._%+-]{1,100} *@ *[\p{L}\p{N}.-]{1,180}\.[\p{L}]{2,30}/gu, '[ПОЧТА]')
    .replace(/@[\p{L}\d_]{3,64}/gu, '[КОНТАКТ]')
    .replace(/(?<!\d)\+?\d(?:[ ().–—-]{0,4}\d){9,}(?!\d)/gu, '[КОНТАКТ]')
    .replace(/(?:телефон|тел\.|моб\.|доб\.) *[:=]? *\+?\d[\d ()–—-]{0,24}\d/giu, '[КОНТАКТ]')
    .replace(
      /(?<!\p{L})(?:[Гг]\. *[Оо]\.|[Гг]\.|[Гг]ород(?:е|а)?|[Пп]ос[её]лок|[Дд]еревня|[Сс]ело) *(?:[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?(?: +[А-ЯЁ][а-яё-]+){0,2})/gu,
      '[ГОРОД]'
    )
    .replace(
      /(?<!\p{L})(?:адрес *:|ул\.|улиц[аеуы]|проспект|пр-т|пер\.|переулок|шоссе|микрорайон|мкр\.) *[^\n;"\\]{1,100}?(?:,? *(?:дом|д\.?)? *\d+[а-яё\d/-]*(?:,? *(?:кв\.?|корп\.?|корпус|строение|квартира) *\d+)*|(?=[\n;"\\]|$))/giu,
      '[АДРЕС]'
    )
    .replace(school, '[ОРГАНИЗАЦИЯ]')
    .replace(dedication, '$1')
    .replace(/(?<!\p{L})(?:меня зовут|фио *:|директор *:|учитель *:) +[а-яё-]+(?: +[а-яё-]+){0,2}/giu, '[ЧЕЛОВЕК]')
    .replace(
      /(?<!\p{L})(?:[А-ЯЁа-яё-]{2,35} +){1,2}(?!уровн|основн|духовн|верховн)[а-яё-]{2,30}(?:овн|евн|иничн|ьичн)(?:а|ы|е|ой|у)(?!\p{L})/giu,
      person
    )
    .replace(/(?<!\p{L})(?:[а-яё-]{2,35} +){1,2}[а-яё-]{2,30}(?:ович|евич)(?:а|у|ем|е)?(?!\p{L})/giu, person)
    .replace(/(?<!\p{L})(?:[А-ЯЁ]{2,35} +){1,2}[А-ЯЁ]{2,35}(?!\p{L})/gu, '[ЧЕЛОВЕК]')
    .replace(
      /(?<!\p{L})(?:(?:в|из) +)?(?:Москв[аеы]|Химк(?:и|ах|ок)|Мытищ(?:и|ах)?|Подольск[ае]?|Балаших[аеуы]|Красногорск[ае]?|Одинцово|Коломн[аеы])(?!\p{L})/giu,
      '[ГОРОД]'
    )
    .replace(
      /(?<!\p{L})(?:в|из|под) +[А-ЯЁ][а-яё]{2,35}(?:-[А-ЯЁ][а-яё]+)?(?: +[А-ЯЁ][а-яё-]+)?(?![\p{L}-])/gu,
      '[МЕСТО]'
    )
    .replace(leadingInitials, person)
    .replace(initials, person)
    .replace(fullName, person)
    .replace(introducedName, (_, cue, name) => cue + person(name))
    .replace(titledPerson, (_, role, name) => role + person(name))
    .replace(surname, (_, cue, name) => cue + person(name));
}

function safeContext(value) {
  try {
    return redact(value);
  } catch (error) {
    if (error.code !== 'AI_PRIVACY_BLOCKED') throw error;
    return '';
  }
}

function protectQuestion(text) {
  const prefix = randomBytes(8)
    .toString('hex')
    .replace(/[0-9]/g, (n) => String.fromCharCode(103 + Number(n)));
  const people = new Map();
  const input = redact(text, (name) => {
    if (!people.has(name)) people.set(name, '[ЛИЦО_' + prefix + '_' + (people.size + 1) + ']');
    return people.get(name);
  });
  return {
    input,
    restore(answer) {
      for (const [name, token] of people) answer = answer.replaceAll(token, () => name);
      return answer;
    },
  };
}

module.exports = { redact, safeContext, protectQuestion };
