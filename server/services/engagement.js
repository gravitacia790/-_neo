const { db } = require('../db');
const { z } = require('zod');
const { catalog, sections, keySchema } = require('./publications');

const day = z.string().date();
const filters = z.object({
  from: day.optional(), to: day.optional(),
  section: z.enum(sections).optional(),
  campaign: z.coerce.number().int().positive().safe().optional(),
  key: z.union([keySchema, z.enum(sections)]).optional(),
  metric: z.enum(['visit','view','link','expand','start','notice','recipient','book','cancel','active']).optional()
}).strict();
const midnight = value => new Date(value + 'T00:00:00+03:00');

// A director may register several employees. Preserve both account and booking counts.
async function bookings(end) {
  const rows = [];
  for (const table of ['event_registrations', 'cancelled_bookings']) {
    const extra = table === 'cancelled_bookings' ? ',cancelled_at' : '';
    rows.push(...await db.prepare(
      'SELECT event_id,registered_by,registered_at' + extra + ' FROM ' + table + ' WHERE registered_at < ?'
    ).all(end));
  }
  return rows;
}

async function engagementReport(query) {
  const parsed = filters.safeParse(query);
  if (!parsed.success) return null;
  const f = parsed.data;
  if (!!f.key !== !!f.metric || (f.campaign && (f.from || f.to))) return null;
  const now = new Date();
  const campaigns = await db.prepare(
    'SELECT id, title, sent_at, publication_key FROM announcements WHERE publication_key IS NOT NULL ORDER BY sent_at DESC'
  ).all();
  const campaign = campaigns.find(a => Number(a.id) === f.campaign);
  if (f.campaign && !campaign) return null;
  const start = campaign ? new Date(campaign.sent_at) : f.from ? midnight(f.from) : new Date(0);
  const end = f.to ? new Date(Math.min(+midnight(f.to) + 86400000, +now)) : now;
  if (!(start < end)) return null;

  const epoch = await db.prepare('SELECT applied_at FROM schema_migrations WHERE version = 29').get();
  const directors = new Map((await db.prepare("SELECT id,name FROM users WHERE role='director'").all())
    .map(u => [String(u.id), u.name]));
  const audience = campaign && new Set((await db.prepare(
    'SELECT user_id FROM publication_audience WHERE announcement_id=?'
  ).all(f.campaign)).map(r => String(r.user_id)));
  const items = await catalog();
  const tabs = sections.map(key => ({ key, metrics: {} }));
  const byKey = new Map(tabs.map(t => [t.key,t]));
  for (const item of items.values()) {
    item.metrics = {};
    byKey.set(item.key, item);
  }
  const people = new Map();
  function add(key, metric, id, first, last = first, count = 1) {
    const item = byKey.get(key);
    const uid = String(id);
    if (!item || !directors.has(uid) || (audience && !audience.has(uid))) return;
    const stats = item.metrics[metric] ||= { total: 0, ids: new Set() };
    stats.total += Number(count);
    stats.ids.add(uid);
    if (key === f.key && metric === f.metric) {
      const person = people.get(uid) || { name: directors.get(uid), first, last, total: 0 };
      person.total += Number(count);
      if (first < person.first) person.first = first;
      if (last > person.last) person.last = last;
      people.set(uid, person);
    }
  }
  if (campaign) {
    for (const id of audience) add(campaign.publication_key, 'recipient', id, start);
  } else {
    const visits = await db.prepare(
      "SELECT meta,user_id,COUNT(*) AS n,MIN(created_at) AS first_at,MAX(created_at) AS last_at FROM analytics_events " +
      "WHERE type='tab_view' AND meta IN ('gl','expert','events') AND created_at >= ? AND created_at < ? GROUP BY meta,user_id"
    ).all(start,end);
    for (const v of visits) add(v.meta,'visit',v.user_id,v.first_at,v.last_at,v.n);
  }

  const params = [start,end];
  let condition = '';
  if (campaign) {
    condition = " AND publication_key=? AND (action <> 'notice' OR announcement_id=?)";
    params.push(campaign.publication_key, f.campaign);
  } else if (f.section) {
    condition = ' AND section=?';
    params.push(f.section);
  }
  const hits = await db.prepare(
    'SELECT publication_key,section,action,user_id,COUNT(*) AS n,MIN(created_at) AS first_at,MAX(created_at) AS last_at ' +
    'FROM publication_hits WHERE created_at >= ? AND created_at < ?' + condition +
    ' GROUP BY publication_key,section,action,user_id'
  ).all(...params);
  for (const h of hits) {
    const item = items.get(h.publication_key);
    if (!item) continue;
    if (!item.sections.includes(h.section)) item.sections.push(h.section);
    add(item.key,h.action,h.user_id,h.first_at,h.last_at,h.n);
  }
  if (!f.section || f.section === 'events') {
    for (const b of await bookings(end)) {
      const key = 'e:' + b.event_id;
      if (campaign && key !== campaign.publication_key) continue;
      if (b.registered_at >= start) add(key,'book',b.registered_by,b.registered_at);
      if (!b.cancelled_at || b.cancelled_at >= end) add(key,'active',b.registered_by,b.registered_at);
      else if (b.cancelled_at >= start) add(key,'cancel',b.registered_by,b.cancelled_at);
    }
  }
  if (f.metric) return { people: [...people.values()].sort((a,b) => a.first-b.first) };
  for (const item of byKey.values()) {
    for (const stats of Object.values(item.metrics)) {
      stats.users = stats.ids.size;
      delete stats.ids;
    }
  }
  const publications = [...items.values()].filter(item => {
    if (campaign) return item.key === campaign.publication_key;
    if (item.created >= end) return false;
    return f.section ? item.sections.includes(f.section) : item.sections.length > 0;
  }).sort((a,b) => Number(b.active)-Number(a.active) || b.created-a.created);
  return { tabs, publications, campaigns, since: epoch.applied_at, start: +start ? start : null, end };
}

module.exports = { engagementReport };
