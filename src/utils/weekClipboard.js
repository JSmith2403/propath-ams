import { addDaysISO, mondayOfISO, parseDate } from './blockHelpers';

/**
 * The "board" for copying whole weeks of planned sessions.
 *
 * A clipboard remembers, for each copied session, how many days after the FIRST copied Monday it sat
 * (offsetDays 0–N), so pasting at any Monday lands every session on the same weekday, the same number of
 * weeks apart. Rest days and gaps between weeks are kept.
 *
 *   clip = { sourceAthleteId, sourceAthleteName, startISO, weeks, items: [{ plannedId, offsetDays, name }] }
 */

/** Every Monday from `aISO` to `bISO` inclusive, whichever way round they were picked. */
export function weekMondays(aISO, bISO) {
  const a = mondayOfISO(aISO);
  const b = mondayOfISO(bISO);
  const [from, to] = a <= b ? [a, b] : [b, a];
  const out = [];
  for (let m = from; m <= to; m = addDaysISO(m, 7)) out.push(m);
  return out;
}

/** Build a clipboard from the calendar's planned-session pills inside the picked weeks. */
export function buildWeekClipboard(events, aISO, bISO, source = {}) {
  const mondays = weekMondays(aISO, bISO);
  const startISO = mondays[0];
  const endISO = addDaysISO(mondays[mondays.length - 1], 6);
  const items = (events || [])
    .filter(e => e.is_planned && e._planned_id && e.start_date >= startISO && e.start_date <= endISO)
    .map(e => ({
      plannedId: e._planned_id,
      offsetDays: Math.round((parseDate(e.start_date) - parseDate(startISO)) / 86_400_000),
      name: e.event_name,
    }))
    .sort((x, y) => x.offsetDays - y.offsetDays || String(x.name).localeCompare(String(y.name)));
  return {
    sourceAthleteId: source.athleteId ?? null,
    sourceAthleteName: source.athleteName ?? '',
    startISO,
    endISO,
    weeks: mondays.length,
    items,
  };
}

/**
 * Clipboard from hand-picked sessions: [{ plannedId, dateISO, name }]. Offsets run from the Monday of the
 * earliest, so pasting onto any week keeps each session on its weekday.
 */
export function buildSessionClipboard(sessions, source = {}) {
  const list = (sessions || []).filter(s => s.plannedId && s.dateISO).sort((a, b) => a.dateISO.localeCompare(b.dateISO));
  if (!list.length) return null;
  const startISO = mondayOfISO(list[0].dateISO);
  const items = list.map(s => ({
    plannedId: s.plannedId,
    offsetDays: Math.round((parseDate(s.dateISO) - parseDate(startISO)) / 86_400_000),
    name: s.name,
  }));
  const weeks = Math.floor(items[items.length - 1].offsetDays / 7) + 1;
  return {
    kind: 'sessions',
    sourceAthleteId: source.athleteId ?? null,
    sourceAthleteName: source.athleteName ?? '',
    startISO,
    endISO: addDaysISO(startISO, weeks * 7 - 1),
    weeks,
    items,
  };
}

/** Paste starting on a particular day: the first copied session lands there, the rest keep their spacing. */
export function planPasteOnDay(clip, dateISO) {
  const first = clip?.items?.[0]?.offsetDays ?? 0;
  return (clip?.items || []).map(it => ({
    plannedId: it.plannedId,
    targetDateISO: addDaysISO(dateISO, it.offsetDays - first),
    name: it.name,
  }));
}

/** "'Lower A'" or "3 sessions" or "2 weeks (6 sessions)". */
export function clipboardLabel(clip) {
  if (!clip) return '';
  const n = clip.items.length;
  if (n === 1) return `'${clip.items[0].name}'`;
  if (clip.kind === 'sessions') return `${n} sessions`;
  return `${clip.weeks} week${clip.weeks === 1 ? '' : 's'} (${n} sessions)`;
}

/** Where each copied session lands when pasted so that the clipboard's first Monday maps to `targetISO`'s Monday. */
export function planPaste(clip, targetISO) {
  const target = mondayOfISO(targetISO);
  return (clip?.items || []).map(it => ({
    plannedId: it.plannedId,
    targetDateISO: addDaysISO(target, it.offsetDays),
    name: it.name,
  }));
}

/** First and last day (Mon … Sun) the pasted weeks will cover. */
export function pasteSpan(clip, targetISO) {
  const target = mondayOfISO(targetISO);
  return { startISO: target, endISO: addDaysISO(target, clip.weeks * 7 - 1) };
}
