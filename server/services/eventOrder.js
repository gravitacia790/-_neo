const months = 'января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');

// Dates entered in the pilot have Moscow local time unless ISO supplies an offset.
function eventTime(value) {
  const text = value.trim().toLowerCase();
  const ru = text.match(/^(\d{1,2})\s+([а-я]+)\s+(\d{4})(?:,?\s+(\d{1,2}):(\d{2}))?$/);
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(z|[+-]\d\d:\d\d)?)?$/);
  if (!ru && !iso) return null;
  const [, year, month, day, hour, minute, second, fraction, zone] = iso ||
    [null, ru[3], months.indexOf(ru[2]) + 1, ru[1], ru[4], ru[5]];
  const two = n => String(n || 0).padStart(2, '0');
  const date = year + '-' + two(month) + '-' + two(day);
  const midnight = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== date || Number(hour) > 23) return null;
  const time = two(hour) + ':' + two(minute) + ':' + two(second) + (fraction || '');
  const ms = Date.parse(date + 'T' + time + (zone || '+03:00').toUpperCase());
  if (!Number.isFinite(ms)) return null;
  return { ms, end: ms + (hour ? 0 : 86400000 - 1) };
}

function orderedEventIds(rows, now = Date.now()) {
  return rows.map(({ id, date }) => {
    const time = eventTime(date);
    const past = time && time.end < now;
    return { id, group: !time ? 2 : past ? 1 : 0, key: !time ? 0 : past ? -time.ms : time.ms };
  }).sort((a, b) => a.group - b.group || a.key - b.key || Number(b.id) - Number(a.id))
    .map(item => item.id);
}

function hasEventStarted(date) {
  const time = eventTime(date);
  return !!time && time.end < Date.now();
}

module.exports = { orderedEventIds, hasEventStarted };
