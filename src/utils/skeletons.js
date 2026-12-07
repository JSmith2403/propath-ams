// Skeleton programmes: elite session shapes (Ballistic → Explosive → Strength → Accessory) that a coach
// loads onto an athlete as a starting point. Kept in code, so changing one never touches programming
// already on a calendar. Exercise names are matched to the library exactly (any new one is added on load).
import { addDaysISO } from './blockHelpers';

export const LEVELS = ['0-1 yr', '1-3 yrs', '3-5 yrs', '5+ yrs'];
export const WEEK_LABELS = ['Build', 'Build', 'Peak', 'Ease off'];
export const CATEGORIES = ['Strength', 'Power', 'Conditioning off feet', 'Conditioning'];

const same = (v) => WEEK_LABELS.map(() => v);
const perLevel = (v) => LEVELS.map(() => v);
const pct = (...t) => ({ type: 'percent_1rm', targets: t });

// Every dose is [level][week]; load is one { type, targets[week] } per level; rest is seconds per level.
const BALLISTIC = {
  sets: [[2, 3, 3, 2], [3, 3, 4, 2], [3, 4, 4, 2], [4, 4, 5, 3]],
  reps: [same('3'), same('4'), same('4'), same('3')],
  load: perLevel({ type: 'reps_only', targets: same('Max intent') }),
  rest: [60, 90, 90, 120],
};
const EXPLOSIVE = {
  sets: [[3, 3, 3, 2], [3, 4, 4, 3], [4, 5, 5, 3], [4, 5, 5, 3]],
  reps: [same('3'), same('3'), ['3', '3', '2', '2'], ['3', '2', '2', '2']],
  load: [
    { type: 'reps_only', targets: same('Technique load') },
    pct('65', '70', '75', '65'), pct('72', '77', '82', '70'), pct('75', '80', '85', '70'),
  ],
  rest: [90, 120, 150, 180],
};
const STRENGTH = {
  sets: [[2, 3, 3, 2], [3, 3, 4, 2], [4, 4, 5, 3], [4, 5, 5, 3]],
  reps: [['8', '8', '8', '6'], ['6', '5', '5', '5'], ['5', '4', '3', '3'], ['4', '3', '2', '3']],
  load: [
    { type: 'rir', targets: same('3 RIR') },
    { type: 'rpe', targets: ['6', '7', '8', '6'] },
    pct('77', '82', '86', '75'), pct('80', '86', '90', '75'),
  ],
  rest: [90, 120, 180, 210],
};
const ACCESSORY = {
  sets: [[2, 3, 3, 2], [2, 3, 3, 2], [3, 3, 3, 2], [3, 3, 3, 2]],
  reps: [same('10'), same('8'), same('6-8'), same('6')],
  load: perLevel({ type: 'rir', targets: same('2 RIR') }),
  rest: [60, 60, 60, 60],
};
const TRUNK = {
  sets: ACCESSORY.sets,
  reps: [same('8'), same('8'), same('10'), same('10')],
  load: perLevel({ type: 'reps_only', targets: same('Controlled') }),
  rest: [45, 45, 45, 45],
};

const BLOCKS = {
  A:  { block: 'Ballistic', dose: BALLISTIC, cue: 'Full effort every rep, reset between reps' },
  B:  { block: 'Explosive', dose: EXPLOSIVE, cue: 'End the set when the bar slows or the catch breaks down' },
  C:  { block: 'Strength',  dose: STRENGTH,  cue: 'Control the way down, drive up fast' },
  D1: { block: 'Accessory', dose: ACCESSORY, cue: 'Leave 2 reps in reserve' },
  D2: { block: 'Accessory', dose: ACCESSORY, cue: 'Leave 2 reps in reserve' },
  D3: { block: 'Accessory', dose: TRUNK,     cue: 'Stay braced, no rushing' },
};

// options: one list per level; the first name is the default, the rest are the swaps.
const slot = (code, focus, options) => ({ code, focus, options, ...BLOCKS[code] });

export const SKELETONS = [
  {
    id: 'power-olympic',
    category: 'Power',
    name: 'Olympic lift based',
    summary: '4 weeks, 2 sessions a week: build, build, peak, ease off. Add your own warm up. Percentages are of a tested max for that lift.',
    days: [
      {
        name: 'Clean and squat',
        slots: [
          slot('A', 'Vertical', [
            ['Box Jump', 'Snap Downs', 'Split-stance medicine-ball chest pass'],
            ['Countermovement jump (CMJ)', 'Broad Jump', 'Box Jump'],
            ['Hurdle Jumps', 'Trap-Bar Jump', 'Countermovement jump (CMJ)'],
            ['Depth Jump', 'Trap-Bar Jump', 'Continuous Hurdle Jumps'],
          ]),
          slot('B', 'Clean', [
            ['Hang Clean Pull', 'Hang High Pull', 'Jump Shrug'],
            ['Hang Power Clean', 'Hang Clean Pull', 'Hang Clean'],
            ['Power Clean', 'Hang Power Clean', 'Clean pull'],
            ['Cleans', 'Power Clean', 'Clean pull from blocks'],
          ]),
          slot('C', 'Squat', [
            ['Goblet squat', 'Split Squat', 'Trap Bar Deadlift'],
            ['Front Squat', 'Back Squat', 'Goblet squat'],
            ['Back Squat', 'Front Squat', 'Trap Bar Deadlift'],
            ['Back Squat', 'Front Squat', 'Pause Back Squat'],
          ]),
          slot('D1', 'Posterior chain', [
            ['Glute Bridge', 'Romanian Deadlift'],
            ['Romanian Deadlift', 'Nordic Hamstring Curl'],
            ['Nordic Hamstring Curl', 'Hip Thrust'],
            ['Nordic Hamstring Curl', 'Romanian Deadlift'],
          ]),
          slot('D2', 'Upper pull', [
            ['Inverted rows', 'Chest Supported Dumbbell Row'],
            ['Chest Supported Dumbbell Row', 'Inverted rows', 'Assisted Chin-Up'],
            ['Weighted Chin-Up', 'Chest Supported Dumbbell Row'],
            ['Weighted Chin-Up', 'Chest Supported Dumbbell Row'],
          ]),
          slot('D3', 'Trunk', [
            ['Dead Bug', 'Side Plank'],
            ['Dead Bug', 'Pallof Press'],
            ['Hanging Bent Knee Leg Raise', 'Ab Wheel Rollout'],
            ['Ab Wheel Rollout', 'Hanging Bent Knee Leg Raise'],
          ]),
        ],
      },
      {
        name: 'Snatch and hinge',
        slots: [
          slot('A', 'Horizontal and rotation', [
            ['Broad Jump to Stick', 'Snap Downs', 'Split-stance medicine-ball chest pass'],
            ['Broad Jump', 'Medicine Ball Scoop Toss', 'Lateral Bound & Stick'],
            ['Medicine Ball Rotational Throw', 'Broad Jump', 'Lateral Bound & Stick'],
            ['Medicine Ball Rotational Throw', 'Lateral Bound & Stick', 'Depth Jump'],
          ]),
          slot('B', 'Snatch and overhead', [
            ['Hang High Pull', 'Push Press', 'Jump Shrug'],
            ['Hang Power Snatch', 'Push Press', 'Hang High Pull'],
            ['Hang Snatch Pull', 'Hang Power Snatch', 'Split Jerk'],
            ['Power Snatch', 'Split Jerk', 'Hang Snatch Pull'],
          ]),
          slot('C', 'Hinge', [
            ['Trap Bar Deadlift', 'Romanian Deadlift', 'Goblet squat'],
            ['Trap Bar Deadlift', 'Romanian Deadlift'],
            ['Trap Bar Deadlift', 'Back Squat', 'Romanian Deadlift'],
            ['Trap Bar Deadlift', 'Back Squat', 'Romanian Deadlift'],
          ]),
          slot('D1', 'Single leg', [
            ['Split Squat', 'Lateral Lunge'],
            ['Bulgarian Split Squat', 'Split Squat'],
            ['Bulgarian Split Squat', 'Copenhagen Plank'],
            ['Bulgarian Split Squat', 'Copenhagen Plank'],
          ]),
          slot('D2', 'Upper push', [
            ['Push Up', 'Dumbbell Bench Press'],
            ['Dumbbell Bench Press', 'Landmine Press'],
            ['Bench Press', 'Landmine Press', 'Overhead Press'],
            ['Bench Press', 'Overhead Press', 'Landmine Press'],
          ]),
          slot('D3', 'Trunk', [
            ['Side Plank', 'Pallof Press'],
            ['Pallof Press', 'Side Plank'],
            ['Pallof Press', 'Landmine Rotation'],
            ['Landmine Rotation', 'Pallof Press'],
          ]),
        ],
      },
    ],
  },
];

export const swapKey = (dayIndex, code, level) => `${dayIndex}:${code}:${level}`;
export const exerciseFor = (s, dayIndex, level, swaps) => swaps[swapKey(dayIndex, s.code, level)] || s.options[level][0];

/** Every exercise name the skeleton will use at this level, with the coach's swaps. */
export function chosenExercises(skeleton, level, swaps) {
  return skeleton.days.flatMap((day, di) => day.slots.map((s) => exerciseFor(s, di, level, swaps)));
}

/** What one slot prescribes in one week (week is 0-3). */
export function doseFor(s, level, week) {
  const load = s.dose.load[level];
  return {
    sets: s.dose.sets[level][week],
    reps: s.dose.reps[level][week],
    type: load.type,
    target: load.targets[week],
    rest: s.dose.rest[level],
  };
}

/**
 * The rows that put a skeleton on an athlete's calendar: one block, a session per skeleton day, a section
 * per quality, every week's dose, and a planned session on each chosen weekday (1 = Mon … 7 = Sun).
 * Ids are made here so each table can be written in one go.
 */
export function buildSkeletonRows({ skeleton, level, swaps = {}, athleteId, startMonday, weekdays, displayOrder, exerciseIds, uuid }) {
  const days = [...weekdays].sort((a, b) => a - b);
  if (days.length !== skeleton.days.length) throw new Error(`Choose ${skeleton.days.length} training days.`);
  const weeks = WEEK_LABELS.length;

  const block = {
    id: uuid(),
    athlete_id: athleteId,
    block_name: `${skeleton.category}: ${skeleton.name}`,
    start_date: startMonday,
    end_date: addDaysISO(startMonday, weeks * 7 - 1),
    duration_weeks: weeks,
    notes: `Loaded from a skeleton (${LEVELS[level]} training experience).`,
    display_order: displayOrder,
  };
  const sessions = [], sections = [], exercises = [], prescriptions = [], planned = [];

  skeleton.days.forEach((day, di) => {
    const session = { id: uuid(), block_id: block.id, session_name: day.name, session_order: di };
    sessions.push(session);
    const sectionIds = new Map();

    day.slots.forEach((s, i) => {
      if (!sectionIds.has(s.block)) {
        const section = { id: uuid(), block_session_id: session.id, name: s.block, display_order: sectionIds.size, is_warm_up: false };
        sectionIds.set(s.block, section.id);
        sections.push(section);
      }
      const name = exerciseFor(s, di, level, swaps);
      const exerciseId = exerciseIds.get(name.toLowerCase())?.id;
      if (!exerciseId) throw new Error(`“${name}” is not in the exercise library.`);
      const row = {
        id: uuid(),
        block_session_id: session.id,
        section_id: sectionIds.get(s.block),
        exercise_id: exerciseId,
        display_order: i,
        prescription_type: s.dose.load[level].type,
        notes: s.cue,
        is_warm_up: false,
      };
      exercises.push(row);
      for (let w = 0; w < weeks; w += 1) {
        const d = doseFor(s, level, w);
        prescriptions.push({ session_exercise_id: row.id, week_number: w + 1, sets: d.sets, reps: d.reps, target_value: d.target, rest_seconds: d.rest });
      }
    });

    for (let w = 0; w < weeks; w += 1) {
      planned.push({
        athlete_id: athleteId,
        block_id: block.id,
        block_session_id: session.id,
        week_number: w + 1,
        planned_date: addDaysISO(startMonday, w * 7 + days[di] - 1),
        status: 'planned',
      });
    }
  });

  return { block, sessions, sections, exercises, prescriptions, planned };
}
