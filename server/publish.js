import crypto from 'node:crypto';
import { gzipSync, gunzipSync, strToU8, strFromU8 } from 'fflate';
import { all, get, run, batch } from './db.js';
import { assembleQuestions, readyQuestions, settingsOf } from './questions.js';

// Draft = the content tables the organizer edits. Students only ever see a published
// snapshot: a JSON copy of the published part of the draft, stored in `publications`.
// Each publication also keeps a full draft dump so an older version can be restored.

const CONTENT_TABLES = ['periods', 'topics', 'tests', 'questions', 'options', 'materials', 'persons', 'settings'];

const parseJson = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

export async function readSetting(key, fallback) {
  const row = await get('SELECT value FROM settings WHERE key = ?', key);
  return row ? parseJson(row.value, fallback) : fallback;
}

export async function dumpDraft() {
  // In parallel: each query is a round trip to the database server.
  const rows = await Promise.all(CONTENT_TABLES.map((table) => all(`SELECT * FROM ${table}`)));
  return Object.fromEntries(CONTENT_TABLES.map((table, i) => [table, rows[i]]));
}

/** Builds what students see from a draft dump: only published, complete items. */
function snapshotFrom(dump) {
  const byPos = (a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id;
  const settings = Object.fromEntries(dump.settings.map((s) => [s.key, parseJson(s.value, null)]));
  const periods = [...dump.periods].sort(byPos).map((p, i) => ({
    id: p.id,
    slug: p.slug,
    number: i + 1,
    title: p.title,
    range_label: p.range_label,
    summary: p.summary,
  }));
  const periodIds = new Set(periods.map((p) => p.id));
  const topics = dump.topics
    .filter((t) => t.published && !t.deleted && periodIds.has(t.period_id))
    .sort(byPos)
    .map((t) => ({
      id: t.id,
      period_id: t.period_id,
      slug: t.slug,
      title: t.title,
      range_label: t.range_label,
      summary: t.summary,
      body: t.body,
      key_points: parseJson(t.key_points, []),
      image_id: t.image_id ?? null,
      icon: parseJson(t.icon || 'null', null),
      // Only when set, so topics made before keep the same published version.
      ...(t.grade ? { grade: t.grade } : {}),
      ...(t.publisher ? { publisher: t.publisher } : {}),
    }));
  const topicById = new Map(topics.map((t) => [t.id, t]));
  const topicIds = new Set(topics.map((t) => t.id));
  const testOfQuestion = new Map(dump.questions.map((q) => [q.id, q.test_id]));
  const built = dump.tests
    .filter((x) => x.published && topicIds.has(x.topic_id))
    .sort(byPos)
    .map((x) => ({
      id: x.id,
      topic_id: x.topic_id,
      title: x.title,
      description: x.description || '',
      cover_image_id: x.cover_image_id ?? null,
      // Only when set, so tests that are not tagged keep the same published version. A test
      // without its own grade or publisher takes its topic's (the topic's class and textbook).
      ...(x.grade || topicById.get(x.topic_id)?.grade ? { grade: x.grade || topicById.get(x.topic_id).grade } : {}),
      ...(x.publisher || topicById.get(x.topic_id)?.publisher ? { publisher: x.publisher || topicById.get(x.topic_id).publisher } : {}),
      ...(x.subject ? { subject: x.subject } : {}),
      ...(x.book_year ? { book_year: x.book_year } : {}),
      ...(x.book_authors ? { book_authors: x.book_authors } : {}),
      ...(x.book_pages ? { book_pages: x.book_pages } : {}),
      settings: settingsOf(x.settings),
      // Questions without a correct answer (or otherwise incomplete) cannot be graded: students never get them.
      questions: readyQuestions(
        assembleQuestions(
          dump.questions.filter((q) => q.test_id === x.id),
          dump.options.filter((o) => testOfQuestion.get(o.question_id) === x.id),
        ),
      ),
      ...(x.format === 'quiz' ? { format: 'quiz', source_test_id: x.source_test_id ?? null } : {}),
    }))
    .filter((x) => x.questions.length > 0);
  // Classic tests and quizzes are kept apart: everything that lists `tests` (pages, search,
  // counts, links, reports) stays the classic tests only; quizzes have their own list.
  const tests = built.filter((x) => x.format !== 'quiz');
  const quizzes = built.filter((x) => x.format === 'quiz');
  const materials = dump.materials
    .filter((m) => m.published && (m.topic_id === null || topicIds.has(m.topic_id)))
    .sort(byPos)
    .map((m) => ({ id: m.id, topic_id: m.topic_id, title: m.title, body: m.body, image_id: m.image_id, pdf_id: m.pdf_id }));
  const persons = dump.persons
    .filter((p) => p.published && (p.topic_id === null || topicIds.has(p.topic_id)))
    .sort(byPos)
    .map((p) => ({
      id: p.id,
      topic_id: p.topic_id,
      name: p.name,
      role: p.role,
      reign: p.reign,
      biography: p.biography,
      facts: parseJson(p.facts, []),
      image_id: p.image_id,
    }));
  // Only when there are quizzes, so versions made before keep the same hash.
  return { texts: settings.texts || {}, icons: settings.icons || {}, periods, topics, tests, ...(quizzes.length ? { quizzes } : {}), materials, persons };
}

/** Which list of the snapshot a test lives in: 'quizzes' for a quiz, 'tests' for a classic test. */
const listOf = (dump, testId) => (dump.tests.find((x) => x.id === testId)?.format === 'quiz' ? 'quizzes' : 'tests');
const listIn = (snap, key) => snap[key] || [];
/** A snapshot with one of its two lists replaced (an empty quiz list is left out, as above). */
function withList(snap, key, list) {
  const out = { ...snap, [key]: list };
  if (key === 'quizzes' && !list.length) delete out.quizzes;
  return out;
}

const hashOf = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * Every publication holds a full copy of the content (several MB). Only the newest ones are kept:
 * older copies only filled the database and slowed it down.
 */
export const KEEP_PUBLICATIONS = 10;

export async function prunePublications() {
  await run(
    `DELETE FROM publications WHERE id < (SELECT MIN(id) FROM (SELECT id FROM publications ORDER BY id DESC LIMIT ${KEEP_PUBLICATIONS}))`,
  );
  await run('DELETE FROM snapshots WHERE publication_id NOT IN (SELECT id FROM publications)');
  await run('DELETE FROM publication_info WHERE id NOT IN (SELECT id FROM publications)');
}

const packSnapshot = (snapshot) => Buffer.from(gzipSync(strToU8(JSON.stringify(snapshot)), { level: 6 }));
const unpackSnapshot = (blob) => JSON.parse(strFromU8(gunzipSync(new Uint8Array(blob))));

async function savePublication(note, snapshot, dump) {
  const { lastInsertRowid } = await run(
    'INSERT INTO publications (note, hash, data) VALUES (?, ?, ?)',
    String(note).slice(0, 200),
    hashOf(snapshot),
    JSON.stringify({ snapshot, draft: dump }),
  );
  await run('INSERT OR REPLACE INTO snapshots (publication_id, gz) VALUES (?, ?)', lastInsertRowid, packSnapshot(snapshot));
  await run(
    "INSERT OR REPLACE INTO publication_info (id, note, hash, created_at) VALUES (?, ?, ?, datetime('now'))",
    lastInsertRowid,
    String(note).slice(0, 200),
    hashOf(snapshot),
  );
  await prunePublications();
  return lastInsertRowid;
}

export async function draftStatus() {
  const snapshot = snapshotFrom(await dumpDraft());
  const latest = await get('SELECT id, hash, created_at, note FROM publication_info ORDER BY id DESC LIMIT 1');
  return { has_unpublished: !latest || latest.hash !== hashOf(snapshot), latest: latest || null };
}

export async function publish(note = '') {
  const dump = await dumpDraft();
  const snapshot = snapshotFrom(dump);
  const lastInsertRowid = await savePublication(note, snapshot, dump);
  cache = null;
  return lastInsertRowid;
}

/**
 * Puts one test live (or takes it down) without publishing the rest of the draft: the current
 * snapshot gets this test as it is in the draft now. Returns an error text when it cannot go live.
 */
export async function publishTest(testId, live, note) {
  const dump = await dumpDraft();
  const current = await published();
  const fresh = snapshotFrom(dump);
  const key = listOf(dump, testId);
  const tests = listIn(current, key).filter((x) => x.id !== testId);
  let topics = current.topics;
  if (live) {
    const test = listIn(fresh, key).find((x) => x.id === testId);
    if (!test) {
      const row = dump.tests.find((x) => x.id === testId);
      return current.topics.some((t) => t.id === row?.topic_id) || fresh.topics.some((t) => t.id === row?.topic_id)
        ? 'Тестте оқушыға беруге дайын сұрақ жоқ.'
        : 'Тесттің тақырыбы оқушыларға жарияланбаған. Алдымен тақырыпты жариялаңыз.';
    }
    // The topic may be new in the draft: bring it (and only it) along.
    if (!topics.some((t) => t.id === test.topic_id)) topics = [...topics, fresh.topics.find((t) => t.id === test.topic_id)];
    const order = new Map(listIn(fresh, key).map((x, i) => [x.id, i]));
    tests.push(test);
    tests.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
  }
  const snapshot = withList({ ...current, topics }, key, tests);
  await savePublication(note, snapshot, dump);
  cache = null;
  return null;
}

/**
 * Puts several tests live in one publication, like publishTest does for one: the rest of the
 * draft stays as it is. Topics in `topicIds` (and the topics of these tests) are taken from the
 * draft, so a topic moved to another period shows there. Returns the ids that went live.
 */
export async function publishTests(testIds, topicIds, note) {
  const dump = await dumpDraft();
  const current = await published();
  const fresh = snapshotFrom(dump);
  const want = new Set(testIds);
  const ready = [...fresh.tests, ...listIn(fresh, 'quizzes')].filter((x) => want.has(x.id));
  const refresh = new Set([...topicIds, ...ready.map((x) => x.topic_id)]);
  const freshIds = new Set(fresh.topics.map((t) => t.id));
  const topics = current.topics.filter((t) => !(refresh.has(t.id) && freshIds.has(t.id)));
  for (const t of fresh.topics) if (refresh.has(t.id)) topics.push(t);
  const topicOrder = new Map(fresh.topics.map((t, i) => [t.id, i]));
  topics.sort((a, b) => (topicOrder.get(a.id) ?? 1e9) - (topicOrder.get(b.id) ?? 1e9));
  let snapshot = { ...current, topics };
  for (const key of ['tests', 'quizzes']) {
    const mine = ready.filter((x) => (x.format === 'quiz') === (key === 'quizzes'));
    if (!mine.length) continue;
    const list = [...listIn(current, key).filter((x) => !want.has(x.id)), ...mine];
    const order = new Map(listIn(fresh, key).map((x, i) => [x.id, i]));
    list.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
    snapshot = withList(snapshot, key, list);
  }
  await savePublication(note, snapshot, dump);
  cache = null;
  return ready.map((x) => x.id);
}

/**
 * Puts quizzes live (the copies of live classic tests) without touching anything else that
 * students see: the topics stay as they are published now, so a quiz whose topic is not live
 * waits for its topic. Returns the ids that went live.
 */
export async function publishQuizzes(ids, note) {
  const dump = await dumpDraft();
  const current = await published();
  const fresh = snapshotFrom(dump);
  const want = new Set(ids);
  const liveTopics = new Set(current.topics.map((t) => t.id));
  const ready = listIn(fresh, 'quizzes').filter((x) => want.has(x.id) && liveTopics.has(x.topic_id));
  if (!ready.length) return [];
  const list = [...listIn(current, 'quizzes').filter((x) => !want.has(x.id)), ...ready];
  const order = new Map(listIn(fresh, 'quizzes').map((x, i) => [x.id, i]));
  list.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
  const snapshot = withList(current, 'quizzes', list);
  await savePublication(note, snapshot, dump);
  cache = null;
  return ready.map((x) => x.id);
}

/**
 * Changes the topics and tests students see in place (tags, emblem), without publishing any other
 * draft edit: `fn` edits a copy of the live version; it is stored as a new publication.
 */
export async function patchPublished(fn, note) {
  const snapshot = structuredClone(await published());
  fn(snapshot);
  await savePublication(note, snapshot, await dumpDraft());
  cache = null;
}

/** 'hidden', 'live' or 'changed' (live, with saved edits students do not see yet). */
export async function testLiveState(testId) {
  const snap = await published();
  const live = [...snap.tests, ...listIn(snap, 'quizzes')].find((x) => x.id === testId);
  if (!live) return 'hidden';
  const fresh = snapshotFrom(await dumpDraft());
  const draft = [...fresh.tests, ...listIn(fresh, 'quizzes')].find((x) => x.id === testId);
  return draft && hashOf(draft) === hashOf(live) ? 'live' : 'changed';
}

export async function listPublications() {
  return all('SELECT id, note, created_at FROM publication_info ORDER BY id DESC LIMIT 30');
}

// Child tables first, so nothing is left pointing at a removed parent.
const DELETE_ORDER = ['options', 'questions', 'tests', 'materials', 'persons'];

/**
 * Brings the draft tables back to the draft saved in an older publication. Rows are updated in
 * place (never deleted and re-inserted), because foreign keys cascade: removing a topic would
 * remove students' attempts with it. Topics missing from that version are only marked deleted.
 */
export async function restoreDraft(publicationId) {
  const row = await get('SELECT data FROM publications WHERE id = ?', publicationId);
  if (!row) return false;
  const { draft } = parseJson(row.data, {});
  if (!draft) return false;
  const idList = (table) => (draft[table] || []).map((r) => Number(r.id)).filter(Number.isInteger);
  const notIn = (ids) => (ids.length ? `id NOT IN (${ids.join(',')})` : '1');
  const statements = [
    // Free every slug first so restored topics can take theirs back without UNIQUE clashes.
    ["UPDATE topics SET slug = 'tmp-' || id || '-' || slug"],
    [`UPDATE topics SET deleted = 1, published = 0, slug = 'deleted-' || id WHERE ${notIn(idList('topics'))}`],
    ...DELETE_ORDER.map((t) => [`DELETE FROM ${t} WHERE ${notIn(idList(t))}`]),
  ];
  const keys = (draft.settings || []).map((r) => r.key);
  statements.push([`DELETE FROM settings WHERE key NOT IN (${keys.map(() => '?').join(',') || "''"})`, ...keys]);
  for (const table of CONTENT_TABLES) {
    const pk = table === 'settings' ? 'key' : 'id';
    for (const source of draft[table] || []) {
      const item = table === 'topics' ? { deleted: 0, ...source } : source;
      const cols = Object.keys(item);
      const updates = cols.filter((c) => c !== pk).map((c) => `${c} = excluded.${c}`);
      statements.push([
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
         ON CONFLICT(${pk}) DO ${updates.length ? `UPDATE SET ${updates.join(', ')}` : 'NOTHING'}`,
        ...cols.map((c) => item[c]),
      ]);
    }
  }
  await batch(statements);
  return true;
}

let cache = null;

/**
 * Reads only the gzipped snapshot (~2 MB), never the whole row with the draft (~20 MB), which
 * Turso refused with «Resource exhausted». A publication saved before snapshot_gz existed is
 * read once with json_extract and packed for the next cold starts.
 */
async function readSnapshot(id) {
  const started = Date.now();
  const row = await get('SELECT gz FROM snapshots WHERE publication_id = ?', id);
  if (row?.gz) {
    try {
      const snapshot = unpackSnapshot(row.gz);
      console.log(`[snapshot] #${id} in ${Date.now() - started} ms`);
      return snapshot;
    } catch (err) {
      console.error(`[snapshot] #${id} broken copy:`, err?.message);
    }
  }
  // Once per publication saved before the snapshots table: read it from the big row and store it.
  let snapshot = null;
  const legacy = await get('SELECT snapshot_gz FROM publications WHERE id = ?', id);
  if (legacy?.snapshot_gz) {
    try {
      snapshot = unpackSnapshot(legacy.snapshot_gz);
    } catch {
      snapshot = null;
    }
  }
  if (!snapshot?.periods) {
    const old = await get("SELECT json_extract(data, '$.snapshot') AS s FROM publications WHERE id = ?", id);
    snapshot = parseJson(old?.s, {});
  }
  console.log(`[snapshot] #${id} from the publication row in ${Date.now() - started} ms`);
  if (snapshot?.periods) {
    await run('INSERT OR REPLACE INTO snapshots (publication_id, gz) VALUES (?, ?)', id, packSnapshot(snapshot)).catch((err) =>
      console.error(`[snapshot] #${id} could not store its copy:`, err?.message),
    );
  }
  return snapshot;
}

let pending = null;

/** The latest published snapshot, cached per process and re-read when a newer publication exists. */
export async function published() {
  const latest = await get('SELECT id FROM publications ORDER BY id DESC LIMIT 1');
  if (!latest) return snapshotFrom(await dumpDraft());
  if (cache?.id === latest.id) return cache.snapshot;
  // Requests arriving together on a cold instance share one read instead of each fetching it.
  if (pending?.id !== latest.id) {
    const id = latest.id;
    pending = {
      id,
      promise: readSnapshot(id).then(
        (snapshot) => {
          cache = { id, snapshot };
          return snapshot;
        },
        (err) => {
          pending = null;
          throw err;
        },
      ),
    };
  }
  return pending.promise;
}

export async function ensureFirstPublication() {
  if (!(await get('SELECT 1 AS ok FROM publications LIMIT 1'))) await publish('Бастапқы нұсқа');
}
