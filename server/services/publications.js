const { db } = require('../db');
const { z } = require('zod');

const keySchema = z.string().regex(/^[me]:[1-9]\d{0,14}$/);
const sections = ['gl', 'expert', 'events'];

async function catalog(keys, client = db) {
  async function select(prefix, sql) {
    if (!keys) return client.prepare(sql).all();
    const ids = [...new Set(keys.filter(k => k.startsWith(prefix)).map(k => Number(k.slice(2))))];
    if (!ids.length) return [];
    return client.prepare(sql + ' WHERE id IN (' + ids.map(() => '?').join(',') + ')').all(...ids);
  }
  const events = await select('e:', 'SELECT id, title, status, deleted_at, created_at FROM events');
  const materials = await select('m:', 'SELECT id, title, category, description, material_type, event_id, published, url, created_at FROM seminar_materials');
  const items = new Map();
  for (const e of events) {
    const key = 'e:' + e.id;
    items.set(key, { key, title: e.title, sections: ['events'], created: e.created_at,
      active: !e.deleted_at && e.status === 'published', type: 'event' });
  }
  for (const m of materials) {
    const places = [];
    if (['gl','expert'].includes(m.category)) places.push(m.category);
    if (m.event_id && m.url && /^[1-9]\d*$/.test(m.event_id)) places.push('events');
    const key = 'm:' + m.id;
    items.set(key, { key, title: m.title, sections: places, created: m.created_at, eventId: m.event_id,
      active: !!m.published, expandable: m.category === 'expert' && m.description?.length > 240, type: m.url ? m.material_type : 'article' });
  }
  return items;
}

async function destination(key, client = db) {
  const item = (await catalog([key], client)).get(key);
  if (!item?.active || !item.sections.length) return null;
  const section = item.sections[0];
  const eventId = section === 'events' ? (key.startsWith('e:') ? key.slice(2) : item.eventId) : null;
  if (eventId && key.startsWith('m:') && !(await catalog(['e:' + eventId], client)).get('e:' + eventId)?.active) return null;
  return { key, section, eventId };
}

async function announcementTarget(id, user) {
  const row = await db.prepare(
    'SELECT a.publication_key FROM announcements a JOIN publication_audience p ON a.id=p.announcement_id WHERE a.id=? AND p.user_id=?'
  ).get(id, user);
  return row && destination(row.publication_key);
}

const hit = z.object({
  key: keySchema,
  section: z.enum([...sections, 'calendar']),
  action: z.enum(['view','link','start','expand','notice']),
  announcement: z.number().int().positive().safe().optional()
}).strict();

async function track(user, body) {
  const parsed = z.array(hit).min(1).max(50).safeParse(body);
  if (!parsed.success) return false;
  if (user.role !== 'director') return true;
  const items = await catalog(parsed.data.map(h => h.key));
  const params = [];
  const rows = [];
  for (const h of parsed.data) {
    const item = items.get(h.key);
    if (!item?.active) continue;
    if (h.section === 'calendar' ? item.type !== 'event' && !item.eventId : !item.sections.includes(h.section)) continue;
    if (h.action === 'notice') {
      if (!h.announcement) return false;
      const target = await announcementTarget(h.announcement, user.id);
      if (!target || target.key !== h.key || target.section !== h.section) return false;
    } else if (h.announcement) return false;
    if (h.action === 'start' && item.type !== 'event') return false;
    if (h.action === 'link' && ['event','article'].includes(item.type)) return false;
    if (h.action === 'expand' && h.section !== 'expert') return false;
    rows.push('(?,?,?,?,?)');
    params.push(user.id, h.key, h.section, h.action, h.announcement || null);
  }
  if (rows.length) await db.prepare(
    'INSERT INTO publication_hits (user_id,publication_key,section,action,announcement_id) VALUES ' + rows.join(',')
  ).run(...params);
  return true;
}

module.exports = { sections, catalog, keySchema, destination, announcementTarget, track };
