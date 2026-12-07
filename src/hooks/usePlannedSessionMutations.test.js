import { describe, it, expect, vi, beforeEach } from 'vitest';

// A small in-memory stand-in for the database: enough of the query builder for copy and move.
const db = {};
const writes = [];
let nextId = 0;
vi.mock('../lib/supabase', () => {
  const from = (table) => {
    const filters = [];
    let op = 'select', payload, order, one = false, max = Infinity;
    const run = () => {
      db[table] ||= [];
      const match = (r) => filters.every(f => f(r));
      let rows;
      if (op !== 'select') writes.push(`${op} ${table}`);
      if (op === 'upsert') {
        rows = [].concat(payload).filter(p => !db[table].some(r => r.session_exercise_id === p.session_exercise_id && r.week_number === p.week_number));
        db[table].push(...rows.map(r => ({ id: `new${++nextId}`, ...r })));
      } else if (op === 'insert') {
        rows = [].concat(payload).map(r => ({ id: `new${++nextId}`, ...r }));
        db[table].push(...rows);
      } else {
        rows = db[table].filter(match);
        if (op === 'update') rows.forEach(r => Object.assign(r, payload));
        if (op === 'delete') db[table] = db[table].filter(r => !match(r));
      }
      if (order) rows = [...rows].sort((a, b) => (a[order.col] - b[order.col]) * (order.asc ? 1 : -1));
      rows = rows.slice(0, max).map(r => ({ ...r }));
      return { data: one ? rows[0] ?? null : rows, error: null };
    };
    const q = {
      select: () => q,
      insert: (p) => { op = 'insert'; payload = p; return q; },
      upsert: (p) => { op = 'upsert'; payload = p; return q; },
      update: (p) => { op = 'update'; payload = p; return q; },
      delete: () => { op = 'delete'; return q; },
      eq: (c, v) => { filters.push(r => r[c] === v); return q; },
      neq: (c, v) => { filters.push(r => r[c] !== v); return q; },
      in: (c, v) => { filters.push(r => v.includes(r[c])); return q; },
      lte: (c, v) => { filters.push(r => r[c] <= v); return q; },
      gte: (c, v) => { filters.push(r => r[c] >= v); return q; },
      order: (col, o) => { order = { col, asc: o?.ascending !== false }; return q; },
      limit: (n) => { max = n; return q; },
      single: () => { one = true; return q; },
      maybeSingle: () => { one = true; return q; },
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return { supabase: { from } };
});

const { copyPlannedSession, movePlannedSession, pastePlannedSessions, readSessionsForCopy } = await import('./usePlannedSessionMutations');

beforeEach(() => {
  Object.keys(db).forEach(k => delete db[k]);
  writes.length = 0;
  Object.assign(db, {
    training_blocks: [{ id: 'blk', athlete_id: 'a', block_name: 'FreeForm', start_date: '2026-12-07', end_date: '2026-12-13', display_order: 1 }],
    block_sessions: [{ id: 'bs', block_id: 'blk', session_name: 'Lower', session_order: 0, coach_notes: null }],
    session_sections: [{ id: 'sec', block_session_id: 'bs', name: 'Main', display_order: 0, is_warm_up: false }],
    session_exercises: [{ id: 'ex', block_session_id: 'bs', section_id: 'sec', exercise_id: 'squat', display_order: 0 }],
    exercise_week_prescriptions: [{ id: 'rx', session_exercise_id: 'ex', week_number: 1, sets: 4, reps: '5' }],
    session_step_notes: [{ id: 'n', block_session_id: 'bs', section_id: 'sec', display_order: 1, content: 'Pause at the bottom' }],
    planned_sessions: [{ id: 'p', athlete_id: 'a', block_id: 'blk', block_session_id: 'bs', week_number: 1, planned_date: '2026-12-07', status: 'planned' }],
  });
});

const copied = () => db.planned_sessions.find(r => r.id !== 'p');

describe('copying and moving sessions between weeks', () => {
  it('copies onto a week outside the block, with its section, exercise, sets and reps', async () => {
    const res = await pastePlannedSessions({ pairs: [{ plannedId: 'p', targetDateISO: '2027-01-13' }], targetAthleteId: 'a' });
    expect(res).toMatchObject({ ok: true, copied: 1 });
    const row = copied();
    expect(row).toMatchObject({ planned_date: '2027-01-13', week_number: 1, status: 'planned' });
    const ex = db.session_exercises.find(x => x.block_session_id === row.block_session_id);
    expect(db.session_sections.find(x => x.id === ex.section_id).block_session_id).toBe(row.block_session_id);
    expect(db.exercise_week_prescriptions.find(x => x.session_exercise_id === ex.id)).toMatchObject({ sets: 4, reps: '5' });
  });
  it('copy does the same', async () => {
    expect((await copyPlannedSession('p', '2026-12-23')).ok).toBe(true);
    expect(copied().planned_date).toBe('2026-12-23');
  });
  it('gives a later week of the same block the copied sets and reps', async () => {
    db.training_blocks[0].end_date = '2027-01-03';
    await copyPlannedSession('p', '2026-12-21');
    expect(copied()).toMatchObject({ block_session_id: 'bs', week_number: 3 });
    expect(db.exercise_week_prescriptions.find(x => x.week_number === 3)).toMatchObject({ sets: 4, reps: '5' });
  });
  it('moves a planned session to another week', async () => {
    expect((await movePlannedSession('p', '2026-12-16')).ok).toBe(true);
    expect(db.planned_sessions.map(r => r.planned_date)).toEqual(['2026-12-16']);
  });
  it('leaves a logged session where it happened', async () => {
    db.planned_sessions[0].status = 'completed';
    const res = await movePlannedSession('p', '2026-12-16');
    expect(res.ok).toBe(false);
    expect(db.planned_sessions.map(r => r.planned_date)).toEqual(['2026-12-07']);
  });
});

describe('pasting several at once', () => {
  const pairs = ['2027-01-04', '2027-01-06', '2027-01-11'].map(targetDateISO => ({ plannedId: 'p', targetDateISO }));
  it('writes each table once, however many sessions', async () => {
    expect(await pastePlannedSessions({ pairs, targetAthleteId: 'a' })).toMatchObject({ ok: true, copied: 3 });
    expect(new Set(writes).size).toBe(writes.length);
    expect(db.session_step_notes.filter(n => n.content === 'Pause at the bottom')).toHaveLength(3);   // the original and one per new week
  });
  it('still pastes after the original has been deleted', async () => {
    const snapshot = await readSessionsForCopy(['p']);
    ['planned_sessions', 'block_sessions', 'session_sections', 'session_exercises', 'exercise_week_prescriptions', 'session_step_notes']
      .forEach(t => { db[t] = []; });
    const res = await pastePlannedSessions({ pairs: pairs.slice(0, 1), targetAthleteId: 'a', snapshot });
    expect(res).toMatchObject({ ok: true, copied: 1 });
    expect(db.session_exercises).toHaveLength(1);
    expect(db.exercise_week_prescriptions[0]).toMatchObject({ sets: 4, reps: '5' });
  });
});
