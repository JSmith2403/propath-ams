import { it, expect, vi } from 'vitest';
const log = [];
let failOn = '';
vi.mock('./supabase', () => {
  const from = (table) => {
    let op = 'select', body;
    const q = {
      select: () => q, eq: () => q, order: () => q, limit: () => q,
      range: () => Promise.resolve({ data: [{ id: 'lib1', name: 'Front squat' }], error: null }),
      maybeSingle: () => Promise.resolve({ data: { display_order: 4 }, error: null }),
      single: () => Promise.resolve({ data: { id: 'new' + log.length }, error: null }),
      insert: (b) => { op = 'insert'; body = b; log.push([op, table, b]); return q; },
      upsert: (b) => { log.push(['upsert', table, b]); return q; },
      delete: () => { log.push(['delete', table]); return q; },
      then: (r) => r({ data: null, error: op === 'insert' && table === failOn ? new Error('boom') : null }),
    };
    return q;
  };
  return { supabase: { from } };
});
it('loads every table, reuses library names, and removes the block if a write fails', async () => {
  const { loadSkeleton } = await import('./loadSkeleton.js');
  const { SKELETONS } = await import('../utils/skeletons.js');
  const args = { skeleton: SKELETONS[0], level: 1, swaps: {}, athleteId: 'a', startMonday: '2026-12-14', weekdays: [1, 4] };
  expect(await loadSkeleton(args)).toEqual({ sessions: 8 });
  expect(log.filter((l) => l[1] !== 'exercise_library').map((l) => l[1])).toEqual(['training_blocks', 'block_sessions', 'session_sections', 'session_exercises', 'exercise_week_prescriptions', 'planned_sessions', 'programming_settings']);
  expect(log.some((l) => l[1] === 'exercise_library' && l[2].name === 'Front Squat')).toBe(false);
  expect(log.find((l) => l[1] === 'training_blocks')[2].display_order).toBe(5);
  log.length = 0; failOn = 'session_exercises';
  await expect(loadSkeleton(args)).rejects.toThrow('boom');
  expect(log.at(-1)).toEqual(['delete', 'training_blocks']);
});
