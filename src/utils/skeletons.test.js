import { describe, expect, it } from 'vitest';
import { LEVELS, SKELETONS, WEEK_LABELS, buildSkeletonRows, chosenExercises, doseFor, swapKey } from './skeletons';

const skeleton = SKELETONS[0];
const ids = (level, swaps) => new Map(chosenExercises(skeleton, level, swaps).map((n) => [n.toLowerCase(), { id: `ex:${n}` }]));
const build = (over = {}) => {
  let n = 0;
  const { level = 2, swaps = {} } = over;
  return buildSkeletonRows({
    skeleton, level, swaps, athleteId: 'a1', startMonday: '2026-12-14', weekdays: [4, 1], displayOrder: 3,
    exerciseIds: ids(level, swaps), uuid: () => `id${n += 1}`, ...over,
  });
};

describe('skeleton programmes', () => {
  it('has a complete dose and a swap choice for every slot, level and week', () => {
    for (const s of SKELETONS) for (const day of s.days) for (const slot of day.slots) {
      expect(slot.options).toHaveLength(LEVELS.length);
      LEVELS.forEach((_, level) => {
        expect(slot.options[level].length).toBeGreaterThan(1);
        WEEK_LABELS.forEach((__, week) => {
          const d = doseFor(slot, level, week);
          expect(d.sets).toBeGreaterThan(0);
          expect(d.reps && d.type && d.target && d.rest).toBeTruthy();
        });
      });
    }
  });

  it('builds a four week block with both days on the chosen weekdays', () => {
    const r = build();
    expect(r.block).toMatchObject({ start_date: '2026-12-14', end_date: '2027-01-10', duration_weeks: 4, display_order: 3 });
    expect(r.sessions.map((s) => s.session_name)).toEqual(['Clean and squat', 'Snatch and hinge']);
    expect(r.sections.filter((s) => s.block_session_id === r.sessions[0].id).map((s) => s.name))
      .toEqual(['Ballistic', 'Explosive', 'Strength', 'Accessory']);
    expect(r.prescriptions).toHaveLength(r.exercises.length * 4);
    expect(r.planned.map((p) => p.planned_date)).toEqual([
      '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04',   // Mondays
      '2026-12-17', '2026-12-24', '2026-12-31', '2027-01-07',   // Thursdays
    ]);
  });

  it('uses the swapped exercise and the level’s loading', () => {
    const swaps = { [swapKey(0, 'C', 2)]: 'Front Squat' };
    const r = build({ swaps });
    const squat = r.exercises[2];
    expect(squat).toMatchObject({ exercise_id: 'ex:Front Squat', prescription_type: 'percent_1rm' });
    const week3 = r.prescriptions.find((p) => p.session_exercise_id === squat.id && p.week_number === 3);
    expect(week3).toMatchObject({ sets: 5, reps: '3', target_value: '86', rest_seconds: 180 });
  });

  it('refuses the wrong number of training days', () => {
    expect(() => build({ weekdays: [1] })).toThrow('Choose 2 training days.');
  });
});
