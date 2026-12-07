import { supabase } from './supabase';
import { resolveExercises } from './importWeekProgramme';
import { buildSkeletonRows, chosenExercises } from '../utils/skeletons';

const plain = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Exact names only: a near match could put a different lift on an athlete's programme.
const exactMatch = (name, library) => {
  const exercise = library.find((e) => plain(e.name) === plain(name));
  return exercise ? { exercise } : null;
};

// Read fresh on every load, and fail if it can't be read: matching against a part-read library would add duplicates.
async function readLibrary() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('exercise_library').select('id, name')
      .eq('is_active', true).order('name').order('id').range(from, from + 999);
    if (error) throw error;
    all.push(...data);
    if (data.length < 1000) return all;
  }
}

/** Puts a skeleton on one athlete's calendar. A failure part way removes the block again. */
export async function loadSkeleton({ skeleton, level, swaps, athleteId, startMonday, weekdays }) {
  const library = await readLibrary();
  const exerciseIds = await resolveExercises(chosenExercises(skeleton, level, swaps), library, exactMatch);

  const { data: last, error: orderErr } = await supabase.from('training_blocks').select('display_order')
    .eq('athlete_id', athleteId).order('display_order', { ascending: false }).limit(1).maybeSingle();
  if (orderErr) throw orderErr;

  const rows = buildSkeletonRows({
    skeleton, level, swaps, athleteId, startMonday, weekdays, exerciseIds,
    displayOrder: (last?.display_order || 0) + 1,
    uuid: () => crypto.randomUUID(),
  });

  const { error: blockErr } = await supabase.from('training_blocks').insert(rows.block);
  if (blockErr) throw blockErr;
  try {
    for (const [table, list] of [
      ['block_sessions', rows.sessions],
      ['session_sections', rows.sections],
      ['session_exercises', rows.exercises],
      ['exercise_week_prescriptions', rows.prescriptions],
      ['planned_sessions', rows.planned],
    ]) {
      const { error } = await supabase.from(table).insert(list);
      if (error) throw error;
    }
  } catch (e) {
    await supabase.from('training_blocks').delete().eq('id', rows.block.id);
    throw e;
  }

  // So the sessions show on their calendar straight away (same as assigning a template).
  const { error: settingsErr } = await supabase.from('programming_settings')
    .upsert({ athlete_id: athleteId, programming_active: true }, { onConflict: 'athlete_id' });
  if (settingsErr) console.warn('[Skeletons] could not switch programming on', settingsErr);

  return { sessions: rows.planned.length };
}
