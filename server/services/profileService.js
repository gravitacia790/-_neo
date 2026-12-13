const fs = require('fs');
const path = require('path');
const { db } = require('../db');
const logger = require('../logger');
const { awardOnce } = require('../rating');
const { reindexDirector } = require('./directorsService');

// Coalesce saves while a request is running. Each attempt reads the latest profile.
const pendingIndexes = new Map();
function reindexAiProfileInBackground(userId) {
  const key = String(userId);
  const pending = pendingIndexes.get(key);
  if (pending?.running) {
    pending.changed = true;
    return;
  }
  if (pending) clearTimeout(pending.timer);
  const job = { running: false, changed: false };
  pendingIndexes.set(key, job);
  async function run(attempt) {
    job.running = true;
    job.changed = false;
    let retry = false;
    try {
      await require('./aiSearchService').reindexDirectorAi(userId);
    } catch (error) {
      retry = attempt < 2 && (error.status === 429 || error.status >= 500);
      logger.warn('ai.profile_reindex_failed');
    }
    job.running = false;
    if (job.changed) return run(0);
    if (!retry) {
      pendingIndexes.delete(key);
      return;
    }
    job.timer = setTimeout(() => run(attempt + 1), attempt ? 30000 : 5000);
    job.timer.unref?.();
  }
  void run(0);
}

async function loadProfile(userId) {
  const user = await db.prepare('SELECT id, email, name, phone, phone_public FROM users WHERE id = ?').get(userId);
  const profile = (await db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId)) || {};
  const strengths = await db.prepare('SELECT name, value FROM profile_strengths WHERE user_id = ?').all(userId);
  const skills = await db.prepare('SELECT name, level FROM profile_skills WHERE user_id = ?').all(userId);
  const tagsRows = await db.prepare('SELECT tag FROM profile_tags WHERE user_id = ?').all(userId);
  const tags = tagsRows.map((r) => r.tag);
  return {
    name: user.name,
    email: user.email,
    phone: user.phone || '',
    phonePublic: !!user.phone_public,
    telegram: profile.telegram || '',
    experience: profile.experience || '',
    interests: profile.interests || '',
    isMentor: !!profile.is_mentor,
    consent: !!profile.consent,
    photo: profile.photo || null,
    strengths,
    skills,
    tags,
    city: profile.city || '',
  };
}

async function loadSchool(userId) {
  const school = await db.prepare('SELECT * FROM schools WHERE user_id = ?').get(userId);
  if (!school) {
    return {
      name: '',
      address: '',
      students: null,
      teachers: null,
      type: '',
      buildingCount: null,
      usefulExperience: '',
      wantToKnow: '',
    };
  }
  return {
    name: school.name || '',
    address: school.address || '',
    students: school.students,
    teachers: school.teachers,
    type: school.type || '',
    buildingCount: school.building_count,
    usefulExperience: school.useful_experience || '',
    wantToKnow: school.want_to_know || '',
  };
}

async function saveProfile(userId, profile) {
  if (profile.phone !== undefined || profile.phonePublic !== undefined) {
    const current = await db.prepare('SELECT phone, phone_public FROM users WHERE id = ?').get(userId);
    await db
      .prepare('UPDATE users SET phone = ?, phone_public = ? WHERE id = ?')
      .run(
        profile.phone !== undefined ? profile.phone : current.phone || '',
        profile.phonePublic !== undefined ? (profile.phonePublic ? true : false) : !!current.phone_public,
        userId
      );
  }

  const tx = db.transaction(async (trx) => {
    await trx.prepare('SELECT id FROM users WHERE id = ? FOR UPDATE').get(userId);
    const exists = await trx.prepare('SELECT user_id FROM profiles WHERE user_id = ?').get(userId);
    if (exists) {
      await trx.prepare(
        `UPDATE profiles SET experience=?, interests=?, telegram=?, is_mentor=?, consent=?, city=?, updated_at=NOW()
         WHERE user_id = ?`
      ).run(
        profile.experience,
        profile.interests,
        profile.telegram || '',
        profile.isMentor ? 1 : 0,
        profile.consent ? 1 : 0,
        profile.city,
        userId
      );
    } else {
      await trx.prepare(
        `INSERT INTO profiles (user_id, experience, interests, telegram, is_mentor, consent, city)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        userId,
        profile.experience,
        profile.interests,
        profile.telegram || '',
        profile.isMentor ? 1 : 0,
        profile.consent ? 1 : 0,
        profile.city
      );
    }

    await trx.prepare('DELETE FROM profile_strengths WHERE user_id = ?').run(userId);
    await trx.prepare('DELETE FROM profile_skills WHERE user_id = ?').run(userId);

    const insertStrength = trx.prepare('INSERT INTO profile_strengths (user_id, name, value) VALUES (?, ?, ?)');
    for (const strength of profile.strengths || []) await insertStrength.run(userId, strength.name, strength.val);

    const insertSkill = trx.prepare('INSERT INTO profile_skills (user_id, name, level) VALUES (?, ?, ?)');
    for (const skill of profile.skills || []) await insertSkill.run(userId, skill.name, skill.level);

    if (Array.isArray(profile.tags)) {
      await trx.prepare('DELETE FROM profile_tags WHERE user_id = ?').run(userId);
      const insertTag = trx.prepare('INSERT INTO profile_tags (user_id, tag) VALUES (?, ?)');
      for (const tag of profile.tags) await insertTag.run(userId, tag);
    }
    if (profile.experience?.trim() || profile.skills?.some(s => s.name.trim()) || profile.strengths?.some(s => s.name.trim())) {
      await awardOnce(trx, userId, 'profile', 'profile_update', 'Заполнил профессиональный профиль', 5);
    }
  });
  await tx();

  await reindexDirector(userId);
  reindexAiProfileInBackground(userId);
  return loadProfile(userId);
}

async function saveSchool(userId, school) {
  const exists = await db.prepare('SELECT user_id FROM schools WHERE user_id = ?').get(userId);
  if (exists) {
    await db.prepare(
      `UPDATE schools SET name=?, address=?, students=?, teachers=?, type=?, building_count=?, useful_experience=?, want_to_know=?
       WHERE user_id = ?`
    ).run(school.name, school.address, school.students, school.teachers, school.type, school.buildingCount, school.usefulExperience, school.wantToKnow, userId);
  } else {
    await db.prepare(
      `INSERT INTO schools (user_id, name, address, students, teachers, type, building_count, useful_experience, want_to_know)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, school.name, school.address, school.students, school.teachers, school.type, school.buildingCount, school.usefulExperience, school.wantToKnow);
  }
  await reindexDirector(userId);
  reindexAiProfileInBackground(userId);
  return loadSchool(userId);
}

async function savePhoto(userId, fileName, uploadDir) {
  const url = '/uploads/' + fileName;
  const old = await db.prepare('SELECT photo FROM profiles WHERE user_id = ?').get(userId);
  const exists = !!old;
  if (exists && old.photo && old.photo.startsWith('/uploads/')) {
    const oldPath = path.join(uploadDir, path.basename(old.photo));
    fs.unlink(oldPath, () => {});
  }
  if (exists) {
    await db.prepare('UPDATE profiles SET photo = ? WHERE user_id = ?').run(url, userId);
  } else {
    await db.prepare('INSERT INTO profiles (user_id, photo) VALUES (?, ?)').run(userId, url);
  }
  await reindexDirector(userId);
  return { photo: url };
}

module.exports = { loadProfile, loadSchool, savePhoto, saveProfile, saveSchool };
