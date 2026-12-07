import { supabase } from '../lib/supabase';
import { getWeekBoard, setWeekBoard } from './useWeekBoard';
import { parseDate, addDaysISO, mondayOfISO } from '../utils/blockHelpers';

/** Reserved block_name used for the lightweight, auto-created 1-week
 *  blocks behind "Plan for a week" / "Plan for 1 Session", and for
 *  cross-week paste targets that don't land in an existing block. Never
 *  applied to a coach-named block, so cleanup logic keyed on this name
 *  can never touch real programming. */
const FREEFORM_NAME = 'FreeForm';

/**
 * usePlannedSessionMutations — per-athlete drag/drop + delete primitives
 * for planned_sessions rows. Used by AthleteWeekViewV2 to power the
 * intuitive session move / copy / delete UX inside Programme.
 *
 * All three operations affect a SINGLE planned_sessions row — squad-wide
 * shuffles are out of scope (by design, see the original product call).
 *
 * Functions return { ok, data?, error? } so callers don't have to wrap
 * each call in try/catch — keeps the optimistic-rollback pattern terse.
 *
 *   movePlannedSession(id, dateISO)   — UPDATE planned_date + week_number
 *   copyPlannedSession(id, dateISO)   — INSERT a fresh row on dateISO
 *   deletePlannedSession(id)          — DELETE the row outright
 *
 * Week number is re-derived from the new date relative to the block's
 * start_date so per-week prescriptions still resolve correctly after a
 * move. Dropping a session outside the block window is rejected — the
 * caller surfaces that as a toast.
 */

/** Days between two YYYY-MM-DD ISO dates, signed. */
function daysBetweenISO(fromISO, toISO_) {
  const a = parseDate(fromISO);
  const b = parseDate(toISO_);
  return Math.round((b - a) / 86_400_000);
}

/**
 * 1-indexed week number for `targetISO` within the block whose start +
 * end dates we already know. Returns null if outside the window.
 */
function weekNumberWithin(blockStartISO, blockEndISO, targetISO) {
  if (!blockStartISO) return null;
  if (targetISO < blockStartISO) return null;
  if (blockEndISO && targetISO > blockEndISO) return null;
  const days = daysBetweenISO(blockStartISO, targetISO);
  return Math.floor(days / 7) + 1;
}

async function fetchBlockWindow(blockId) {
  const { data, error } = await supabase
    .from('training_blocks')
    .select('start_date, end_date')
    .eq('id', blockId)
    .single();
  if (error) return { ok: false, error };
  return { ok: true, start: data.start_date, end: data.end_date };
}

export async function movePlannedSession(plannedId, newDateISO) {
  const { data: row, error: e1 } = await supabase
    .from('planned_sessions')
    .select('athlete_id, block_id, planned_date, status')
    .eq('id', plannedId)
    .single();
  if (e1) return { ok: false, error: e1 };
  if (row.planned_date === newDateISO) return { ok: true, noop: true };

  const win = await fetchBlockWindow(row.block_id);
  if (!win.ok) return win;
  const week = weekNumberWithin(win.start, win.end, newDateISO);
  if (week == null) {
    // Another week altogether: carry the session across, then take the original away.
    // Completed or missed sessions hold the athlete's record, so those stay where they happened.
    if (row.status !== 'planned') return { ok: false, error: new Error('This session has already been logged, so it can\'t move. Copy it instead.') };
    const res = await pastePlannedSessions({ pairs: [{ plannedId, targetDateISO: newDateISO }], targetAthleteId: row.athlete_id });
    if (!res.ok) { await undoPastedSessions(res.created); return res; }
    return deletePlannedSession(plannedId);
  }

  const { error } = await supabase
    .from('planned_sessions')
    .update({ planned_date: newDateISO, week_number: week })
    .eq('id', plannedId);
  if (error) return { ok: false, error };
  return { ok: true };
}

/**
 * Find a training_block covering `dateISO`, or create a lightweight
 * 1-week "FreeForm" one if none exists — the paste target for a
 * session copied onto a week with no programme of its own yet.
 */
export async function findOrCreateFreeFormBlock(athleteId, dateISO) {
  const { data: existing, error: e1 } = await supabase
    .from('training_blocks')
    .select('id, start_date, end_date')
    .eq('athlete_id', athleteId)
    .lte('start_date', dateISO)
    .gte('end_date', dateISO)
    .limit(1)
    .maybeSingle();
  if (e1) return { ok: false, error: e1 };
  if (existing) return { ok: true, block: existing };

  const { data: maxRow } = await supabase
    .from('training_blocks')
    .select('display_order')
    .eq('athlete_id', athleteId)
    .order('display_order', { ascending: false })
    .limit(1)
    .maybeSingle();

  const startDate = mondayOfISO(dateISO);
  const { data: created, error: e2 } = await supabase
    .from('training_blocks')
    .insert({
      athlete_id: athleteId,
      block_name: FREEFORM_NAME,
      start_date: startDate,
      end_date: addDaysISO(startDate, 6),
      duration_weeks: 1,
      display_order: (maxRow?.display_order || 0) + 1,
    })
    .select()
    .single();
  if (e2) return { ok: false, error: e2 };
  return { ok: true, block: created, created: true };
}

/** Copy one planned session onto any date (same athlete). */
export async function copyPlannedSession(plannedId, newDateISO) {
  const { data: src, error } = await supabase.from('planned_sessions').select('athlete_id').eq('id', plannedId).single();
  if (error) return { ok: false, error };
  const res = await pastePlannedSessions({ pairs: [{ plannedId, targetDateISO: newDateISO }], targetAthleteId: src.athlete_id });
  if (!res.ok) await undoPastedSessions(res.created);
  return res;
}

export async function deletePlannedSession(plannedId) {
  const { data: row } = await supabase
    .from('planned_sessions')
    .select('block_id, block_session_id')
    .eq('id', plannedId)
    .single();

  const { error } = await supabase
    .from('planned_sessions')
    .delete()
    .eq('id', plannedId);
  if (error) return { ok: false, error };

  // Housekeeping: an auto-created FreeForm block whose last session
  // occurrence was just removed shouldn't linger as an empty chip on
  // the timeline. Keyed strictly on the reserved FreeForm name, so a
  // coach-named structured block is never touched by this cleanup.
  if (row?.block_id) {
    const { data: block } = await supabase
      .from('training_blocks')
      .select('block_name')
      .eq('id', row.block_id)
      .single();
    if (block?.block_name === FREEFORM_NAME) {
      const { count: remainingOccurrences } = await supabase
        .from('planned_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('block_session_id', row.block_session_id);
      if (!remainingOccurrences) {
        await supabase.from('block_sessions').delete().eq('id', row.block_session_id);
        const { count: remainingSessions } = await supabase
          .from('block_sessions')
          .select('id', { count: 'exact', head: true })
          .eq('block_id', row.block_id);
        if (!remainingSessions) {
          await supabase.from('training_blocks').delete().eq('id', row.block_id);
        }
      }
    }
  }
  return { ok: true };
}

export async function bulkDeletePlannedSessions(plannedIds) {
  if (!plannedIds?.length) return { ok: true, deleted: 0 };
  const { error } = await supabase
    .from('planned_sessions')
    .delete()
    .in('id', plannedIds);
  if (error) return { ok: false, error };
  return { ok: true, deleted: plannedIds.length };
}

/**
 * Create a fresh planned_session for a block_session template on a
 * specific date. Used by the empty-day "+ Add session" popover.
 */
export async function createPlannedSession({ athleteId, blockId, blockSessionId, plannedDateISO }) {
  const win = await fetchBlockWindow(blockId);
  if (!win.ok) return win;
  const week = weekNumberWithin(win.start, win.end, plannedDateISO);
  if (week == null) {
    return { ok: false, error: new Error('That date is outside this block.') };
  }
  const { data, error } = await supabase
    .from('planned_sessions')
    .insert({
      athlete_id:       athleteId,
      block_id:         blockId,
      block_session_id: blockSessionId,
      week_number:      week,
      planned_date:     plannedDateISO,
      status:           'planned',
    })
    .select()
    .single();
  if (error) return { ok: false, error };
  return { ok: true, data };
}

/**
 * For the "+ Add session" popover — list every block_session template
 * available to this athlete on a given date. We look up which
 * training_blocks the date falls inside, then return the joined
 * session templates grouped by block.
 *
 * Returns:
 *   [{ block: { id, block_name }, sessions: [{ id, session_name, session_order }] }]
 */
export async function listAddableSessionsForDate(athleteId, plannedDateISO) {
  const { data: blocks, error: e1 } = await supabase
    .from('training_blocks')
    .select('id, block_name, start_date, end_date')
    .eq('athlete_id', athleteId)
    .lte('start_date', plannedDateISO)
    .gte('end_date',   plannedDateISO)
    .order('start_date', { ascending: false });
  if (e1) return { ok: false, error: e1 };
  if (!blocks?.length) return { ok: true, groups: [] };

  const blockIds = blocks.map(b => b.id);
  const { data: sessions, error: e2 } = await supabase
    .from('block_sessions')
    .select('id, block_id, session_name, session_order')
    .in('block_id', blockIds)
    .order('session_order', { ascending: true });
  if (e2) return { ok: false, error: e2 };

  const byBlock = new Map(blocks.map(b => [b.id, []]));
  for (const s of sessions || []) {
    if (byBlock.has(s.block_id)) byBlock.get(s.block_id).push(s);
  }
  return {
    ok: true,
    groups: blocks.map(b => ({ block: b, sessions: byBlock.get(b.id) || [] })),
  };
}

// ─── Paste a copied run of weeks ─────────────────────────────────────────────

// ── Copy & paste ─────────────────────────────────────────────────────────
// Reads and writes happen in batches (one request per table, not per session), with ids made here so
// nothing has to be read back between writes.

const rows = async (query) => {
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
};
const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size));

/** Everything needed to recreate the given planned sessions. */
export async function readSessionsForCopy(plannedIds) {
  const planned = await rows(supabase.from('planned_sessions')
    .select('id, athlete_id, block_id, block_session_id, week_number').in('id', plannedIds));
  const ids = [...new Set(planned.map(p => p.block_session_id))];
  if (!ids.length) return { planned, sessions: [], sections: [], exercises: [], notes: [], loads: [] };
  const [sessions, sections, exercises, notes] = await Promise.all([
    rows(supabase.from('block_sessions').select('id, session_name, coach_notes').in('id', ids)),
    rows(supabase.from('session_sections').select('id, block_session_id, name, display_order, is_warm_up').in('block_session_id', ids)),
    rows(supabase.from('session_exercises')
      .select('id, block_session_id, section_id, superset_group_id, exercise_id, display_order, group_label, group_colour, prescription_type, notes, is_warm_up')
      .in('block_session_id', ids)),
    rows(supabase.from('session_step_notes').select('block_session_id, section_id, display_order, content').in('block_session_id', ids)),
  ]);
  // Asked for in small groups: one request returns at most 1,000 rows, and a long block has many per exercise.
  const loads = (await Promise.all(chunks(exercises.map(e => e.id), 30).map(group => rows(supabase.from('exercise_week_prescriptions')
    .select('session_exercise_id, week_number, sets, reps, target_value, rest_seconds, override_exercise_id')
    .in('session_exercise_id', group))))).flat();
  return { planned, sessions, sections, exercises, notes, loads };
}

/**
 * Put a clipboard on the board and keep a copy of what's in it, so pasting is quick and still works if the
 * original is moved or deleted afterwards.
 */
export function copyToBoard(clip) {
  setWeekBoard(clip);
  if (!clip) return;
  readSessionsForCopy(clip.items.map(i => i.plannedId))
    .then(snapshot => { if (getWeekBoard() === clip) setWeekBoard({ ...clip, snapshot }); })
    .catch(() => { /* paste will read the originals instead */ });
}

/** The loads to use for `week`: that week's, else the nearest earlier one, else the first there is. */
function loadFor(loads, exerciseId, week) {
  const list = loads.filter(l => l.session_exercise_id === exerciseId).sort((a, b) => a.week_number - b.week_number);
  return list.find(l => l.week_number === week) || [...list].reverse().find(l => l.week_number < week) || list[0] || null;
}

/**
 * Paste planned sessions onto an athlete (the same one or another).
 *
 * pairs = [{ plannedId, targetDateISO }] — see planPaste() in utils/weekClipboard.
 * Inside the same athlete's block the session is shared with that week's loads; anywhere else it is
 * copied in full into whatever block covers the date (a one-week FreeForm block if none does).
 *
 * → { ok, copied, reused, cloned, missing, created } — `created` is what undoPastedSessions() takes back.
 */
export async function pastePlannedSessions({ pairs, targetAthleteId, snapshot = null }) {
  const created = { plannedIds: [], blockSessionIds: [], blockIds: [] };
  if (!pairs?.length) return { ok: true, copied: 0, reused: 0, cloned: 0, missing: 0, created };
  try {
    const wanted = [...new Set(pairs.map(p => p.plannedId))];
    const kept = snapshot && wanted.every(id => snapshot.planned.some(p => p.id === id));
    const src = kept ? snapshot : await readSessionsForCopy(wanted);
    const srcById = new Map(src.planned.map(p => [p.id, p]));
    const live = pairs.filter(p => srcById.has(p.plannedId));
    if (!live.length) throw new Error('Nothing to paste — the copied sessions no longer exist.');

    // 1. Which block each date goes into.
    const blocks = await rows(supabase.from('training_blocks').select('id, start_date, end_date, display_order').eq('athlete_id', targetAthleteId));
    const covers = (b, iso) => weekNumberWithin(b.start_date, b.end_date, iso) != null;
    let order = Math.max(0, ...blocks.map(b => b.display_order || 0));
    const newBlocks = [];
    const plan = live.map(({ plannedId, targetDateISO }) => {
      const s = srcById.get(plannedId);
      const own = s.athlete_id === targetAthleteId ? blocks.find(b => b.id === s.block_id && covers(b, targetDateISO)) : null;
      let target = own || blocks.find(b => covers(b, targetDateISO)) || newBlocks.find(b => covers(b, targetDateISO));
      if (!target) {
        const start = mondayOfISO(targetDateISO);
        target = { id: crypto.randomUUID(), athlete_id: targetAthleteId, block_name: FREEFORM_NAME, start_date: start,
          end_date: addDaysISO(start, 6), duration_weeks: 1, display_order: ++order };
        newBlocks.push(target);
      }
      return { s, date: targetDateISO, target, own: !!own, week: weekNumberWithin(target.start_date, target.end_date, targetDateISO) };
    });

    const existing = await rows(supabase.from('block_sessions').select('id, block_id, session_order')
      .in('block_id', [...new Set(plan.map(x => x.target.id))]));
    const nextOrder = new Map();
    existing.forEach(b => nextOrder.set(b.block_id, Math.max(nextOrder.get(b.block_id) ?? 0, b.session_order + 1)));

    // 2. Work out every row to write.
    const add = { blockSessions: [], sections: [], exercises: [], notes: [], loads: [] };
    const clones = new Map();        // "source session|target block" → { id, exercises: [[oldId, newId]] }
    const loaded = new Set();        // "clone|week" already given loads
    const shared = [];               // sessions reused inside their own block: { blockSessionId, from, to }
    const plannedRows = [];
    let reused = 0, cloned = 0;

    for (const { s, date, target, own, week } of plan) {
      const stillThere = own && existing.some(b => b.id === s.block_session_id);
      let blockSessionId = s.block_session_id;
      if (stillThere) {
        if (week !== s.week_number) shared.push({ blockSessionId, from: s.week_number, to: week });
        reused++;
      } else {
        const key = `${s.block_session_id}|${target.id}`;
        let clone = clones.get(key);
        if (!clone) {
          const original = src.sessions.find(x => x.id === s.block_session_id);
          if (!original) throw new Error('One of the copied sessions no longer exists. Copy it again.');
          const id = crypto.randomUUID();
          const sessionOrder = nextOrder.get(target.id) ?? 0;
          nextOrder.set(target.id, sessionOrder + 1);
          add.blockSessions.push({ id, block_id: target.id, session_name: original.session_name, session_order: sessionOrder, coach_notes: original.coach_notes });

          const sectionIds = new Map();
          src.sections.filter(x => x.block_session_id === s.block_session_id).forEach(({ id: old, ...rest }) => {
            sectionIds.set(old, crypto.randomUUID());
            add.sections.push({ ...rest, id: sectionIds.get(old), block_session_id: id });
          });
          const supersets = new Map();
          const exercises = [];
          src.exercises.filter(x => x.block_session_id === s.block_session_id).forEach(({ id: old, section_id, superset_group_id, ...rest }) => {
            if (superset_group_id && !supersets.has(superset_group_id)) supersets.set(superset_group_id, crypto.randomUUID());
            const newId = crypto.randomUUID();
            exercises.push([old, newId]);
            add.exercises.push({ ...rest, id: newId, block_session_id: id, section_id: sectionIds.get(section_id) ?? null,
              superset_group_id: superset_group_id ? supersets.get(superset_group_id) : null });
          });
          src.notes.filter(x => x.block_session_id === s.block_session_id).forEach(n => {
            add.notes.push({ block_session_id: id, section_id: sectionIds.get(n.section_id) ?? null, display_order: n.display_order, content: n.content });
          });
          clone = { id, exercises };
          clones.set(key, clone);
        }
        blockSessionId = clone.id;
        if (!loaded.has(`${clone.id}|${week}`)) {
          loaded.add(`${clone.id}|${week}`);
          clone.exercises.forEach(([old, newId]) => {
            const l = loadFor(src.loads, old, s.week_number);
            if (l) add.loads.push({ session_exercise_id: newId, week_number: week, sets: l.sets, reps: l.reps, target_value: l.target_value, rest_seconds: l.rest_seconds, override_exercise_id: l.override_exercise_id });
          });
        }
        cloned++;
      }
      plannedRows.push({ id: crypto.randomUUID(), athlete_id: targetAthleteId, block_id: target.id, block_session_id: blockSessionId,
        week_number: week, planned_date: date, status: 'planned' });
    }

    // 3. Write, parents before children.
    const insert = (table, list) => (list.length ? rows(supabase.from(table).insert(list)) : null);
    if (newBlocks.length) { await insert('training_blocks', newBlocks); created.blockIds = newBlocks.map(b => b.id); }
    if (add.blockSessions.length) { await insert('block_sessions', add.blockSessions); created.blockSessionIds = add.blockSessions.map(b => b.id); }
    await insert('session_sections', add.sections);
    await Promise.all([insert('session_exercises', add.exercises), insert('session_step_notes', add.notes)]);
    await insert('exercise_week_prescriptions', add.loads);

    // A week of a shared block with no sets and reps yet takes them from the week that was copied.
    if (shared.length) {
      const current = await rows(supabase.from('session_exercises').select('id, block_session_id')
        .in('block_session_id', [...new Set(shared.map(x => x.blockSessionId))]));
      const fill = new Map();
      shared.forEach(({ blockSessionId, from, to }) => current.filter(e => e.block_session_id === blockSessionId).forEach(e => {
        const l = loadFor(src.loads, e.id, from);
        if (l) fill.set(`${e.id}|${to}`, { session_exercise_id: e.id, week_number: to, sets: l.sets, reps: l.reps, target_value: l.target_value, rest_seconds: l.rest_seconds, override_exercise_id: l.override_exercise_id });
      }));
      if (fill.size) await rows(supabase.from('exercise_week_prescriptions')
        .upsert([...fill.values()], { onConflict: 'session_exercise_id,week_number', ignoreDuplicates: true }));
    }

    await insert('planned_sessions', plannedRows);
    created.plannedIds = plannedRows.map(r => r.id);
    return { ok: true, copied: plannedRows.length, reused, cloned, missing: pairs.length - live.length, created };
  } catch (error) {
    return { ok: false, error, created };
  }
}

/** Take back a paste: remove the sessions it added, the copies it made, and any FreeForm weeks it created. */
export async function undoPastedSessions(created) {
  if (created?.plannedIds?.length) {
    const { error } = await supabase.from('planned_sessions').delete().in('id', created.plannedIds);
    if (error) return { ok: false, error };
  }
  if (created?.blockSessionIds?.length) {
    const { error } = await supabase.from('block_sessions').delete().in('id', created.blockSessionIds);
    if (error) return { ok: false, error };
  }
  if (created?.blockIds?.length) {
    // Only the empty FreeForm weeks this paste created.
    const { error } = await supabase.from('training_blocks').delete().in('id', created.blockIds).eq('block_name', FREEFORM_NAME);
    if (error) return { ok: false, error };
  }
  return { ok: true };
}

/** The 'planned' (not completed / missed) sessions in a date range — what "Replace" removes after pasting. */
export async function listPlannedInRange(athleteId, startISO, endISO) {
  const { data, error } = await supabase
    .from('planned_sessions').select('id')
    .eq('athlete_id', athleteId).eq('status', 'planned')
    .gte('planned_date', startISO).lte('planned_date', endISO);
  if (error) return { ok: false, error };
  return { ok: true, ids: (data || []).map(r => r.id) };
}

export async function deletePlannedSessions(ids) {
  for (const id of ids) {
    const res = await deletePlannedSession(id);
    if (!res.ok) return res;
  }
  return { ok: true, deleted: ids.length };
}
