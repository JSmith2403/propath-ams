import { addDaysISO } from './blockHelpers';

/**
 * Reads a written programme that is laid out by day, e.g.
 *
 *   Monday
 *   * Hang Clean – 4 x 3
 *   * Chin-up – 3 x 6-8
 *   Wednesday – Upper
 *   * Bench Press – 3 x 6
 *
 * and says which day each exercise belongs to, so a whole week (or several, with "Week 2" headings)
 * can be placed on the calendar in one go. "Session 1", "Session 2" (or "Day 1", "Workout A") headings
 * each make their own session. Plain rules, no AI: fast, free and predictable.
 * An exercise written without sets and reps is still an exercise; anything that reads like an instruction
 * is kept as a note rather than dropped.
 */

const DAY_INDEX = {
  monday: 0, mon: 0, tuesday: 1, tues: 1, tue: 1, wednesday: 2, weds: 2, wed: 2,
  thursday: 3, thurs: 3, thur: 3, thu: 3, friday: 4, fri: 4, saturday: 5, sat: 5, sunday: 6, sun: 6,
};
const DAY_RE = new RegExp(`^(${Object.keys(DAY_INDEX).sort((a, b) => b.length - a.length).join('|')})\\b\\s*[:\\-–—]?\\s*(.*)$`, 'i');
const WEEK_RE = /^week\s*(\d+)\b\s*[:\-–—]?\s*(.*)$/i;
const BULLET_RE = /^\s*(?:[*•·●▪◦]|-(?=\s)|\d+[.)](?=\s))\s*/;
const SESSION_RE = /^(session|workout|day)\s*#?\s*(\d{1,2}|[a-h]|one|two|three|four|five|six|seven)\b\s*[:\-–—.)]?\s*(.*)$/i;
const NOTE_WORDS = /^(warm[\s-]?up|cool[\s-]?down|rest|notes?|focus|keep|aim|rpe|tempo|optional|easy|then|after|before|do|all|each|superset|circuit|finisher|main|accessor(?:y|ies)|conditioning|recovery|off|see|as)\b/i;
// Where sessions with no day named are put in the week (the coach can change any date before adding).
const SPREAD = { 1: [0], 2: [0, 3], 3: [0, 2, 4], 4: [0, 1, 3, 4], 5: [0, 1, 2, 3, 4], 6: [0, 1, 2, 3, 4, 5], 7: [0, 1, 2, 3, 4, 5, 6] };
const SETS_REPS = /(\d+)\s*[x×]\s*(\d+(?:\s*[-–]\s*\d+)?)/i;
// "Name – 3 x 8 each side"  |  "Name: 3 x 8"  |  "Name 3x8"
const EXERCISE_RE = /^(.*?)\s*(?:\s[–—-]\s|[–—:]\s*|\s)\s*(\d+)\s*[x×]\s*(\d+(?:\s*[-–]\s*\d+)?)\s*(.*)$/i;

export const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function cleanName(s) {
  return s.replace(/\s+/g, ' ').replace(/[\s:–—-]+$/, '').trim();
}

/** One line → { name, sets, reps, note } or null if it isn't an exercise with sets and reps. */
export function parseExerciseLine(line) {
  const m = EXERCISE_RE.exec(line.trim());
  if (!m) return null;
  const name = cleanName(m[1]);
  if (!name || /^\d+$/.test(name)) return null;
  return {
    name,
    sets: Number(m[2]),
    reps: m[3].replace(/\s*[-–]\s*/, '-'),
    note: m[4].replace(/^[\s,;(–—-]+|[\s)]+$/g, '').trim(),
  };
}

/** A short line with no numbers that doesn't read like an instruction: an exercise without sets and reps. */
export function isBareExercise(line) {
  return /[a-z]/i.test(line) && !/\d/.test(line) && !/[.!?:;,]$/.test(line)
    && line.split(/\s+/).length <= 6 && !NOTE_WORDS.test(line);
}

const tidy = (raw) => raw.trim().replace(/^#{1,6}\s*/, '').replace(/\*\*|__/g, '').replace(BULLET_RE, '').trim();

/** A heading line → { type: 'week'|'day'|'session', ... } or null. */
function readHeading(line) {
  if (SETS_REPS.test(line)) return null;
  const w = WEEK_RE.exec(line);
  if (w) return { type: 'week', number: Number(w[1]) };
  const s = SESSION_RE.exec(line);
  if (s) {
    const kind = s[1][0].toUpperCase() + s[1].slice(1).toLowerCase();
    const num = s[2].length === 1 ? s[2].toUpperCase() : s[2][0].toUpperCase() + s[2].slice(1).toLowerCase();
    let rest = s[3];
    const dm = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.exec(rest);
    if (dm) rest = rest.replace(dm[0], '').replace(/\(\s*\)/, '');
    rest = cleanName(rest.replace(/^[\s\-–—:(]+|[\s)]+$/g, ''));
    return {
      type: 'session', key: `${kind} ${num}`.toLowerCase(), title: rest ? `${kind} ${num} – ${rest}` : `${kind} ${num}`,
      weekday: dm ? DAY_INDEX[dm[1].toLowerCase()] : null,
    };
  }
  const d = DAY_RE.exec(line);
  // Short forms ("Sat", "Sun") only count alone or before a separator, so "Sun Salutation" stays an exercise.
  if (d && (d[1].length > 5 || !d[2] || /^[a-z]+\s*[:\-–—(]/i.test(line))) {
    return { type: 'day', weekday: DAY_INDEX[d[1].toLowerCase()], label: cleanName(d[2]) };
  }
  return null;
}

/**
 * Text → { weeks: [{ number, days: [{ weekday|null, label, exercises, notes }] }], unreadLines }.
 * Each entry in `days` is one session. `weekday` is 0 (Monday) to 6 (Sunday), or null when the text gave no day.
 */
export function parseWeekText(text) {
  const weeks = [];
  let week = null;
  let day = null;
  let unreadLines = 0;
  let weekHeadings = false;

  const empty = (x) => x && !x.exercises.length && !x.notes.length;
  const startWeek = (number) => {
    week = { number, days: [] };
    weeks.push(week);
    day = null;
  };
  const startDay = (weekday, label, extra = {}) => {
    if (!week) startWeek(weeks.length + 1);
    day = { weekday, label: label || null, exercises: [], notes: [], ...extra };
    week.days.push(day);
  };

  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = tidy(raw);
    if (!line) continue;

    const h = readHeading(line);
    if (h?.type === 'week') { weekHeadings = true; startWeek(h.number); continue; }

    if (h?.type === 'day') {
      // "Session 1" followed by "Monday": the day belongs to that session.
      if (empty(day) && day.session && day.weekday == null) { day.weekday = h.weekday; day.dayNamed = true; continue; }
      // A second "Monday" inside the same week starts the next week.
      if (!weekHeadings && week && week.days.some(x => x.weekday === h.weekday)) startWeek(weeks.length + 1);
      startDay(h.weekday, h.label, { dayNamed: true });
      continue;
    }

    if (h?.type === 'session') {
      if (empty(day) && !day.session) {                 // "Monday" followed by "Session 1"
        day.session = h.key;
        day.label = day.label ? `${h.title} – ${day.label}` : h.title;
        continue;
      }
      if (!weekHeadings && week && week.days.some(x => x.session === h.key)) startWeek(weeks.length + 1);
      const inherited = h.weekday ?? (day?.dayNamed ? day.weekday : null);
      startDay(inherited, h.title, { session: h.key, dayNamed: h.weekday == null && !!day?.dayNamed });
      continue;
    }

    if (!day) startDay(null, null);
    const ex = parseExerciseLine(line);
    if (ex) day.exercises.push(ex);
    else if (isBareExercise(line)) day.exercises.push({ name: cleanName(line), sets: null, reps: null, note: '' });
    else { day.notes.push(line); unreadLines += 1; }
  }

  // Drop empty shells (a heading with nothing under it)
  weeks.forEach(wk => { wk.days = wk.days.filter(x => !empty(x)); });
  return { weeks: weeks.filter(wk => wk.days.length), unreadLines };
}

/**
 * Splits a written programme into one chunk per session heading → [{ title, body }].
 * Used where each session is read separately (the block builder). Fewer than two chunks means "don't split".
 */
export function splitSessionBlocks(text) {
  const blocks = [];
  let current = null;
  const preamble = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const h = readHeading(tidy(raw));
    if (h && h.type !== 'week') {
      const title = h.type === 'session' ? h.title : [WEEKDAY_NAMES[h.weekday], h.label].filter(Boolean).join(' – ');
      if (current && !current.lines.some(l => l.trim())) current.title = `${current.title} – ${title}`;
      else { current = { title, lines: [] }; blocks.push(current); }
      continue;
    }
    (current ? current.lines : preamble).push(raw);
  }
  if (blocks.length && preamble.some(l => l.trim())) blocks[0].lines.unshift(...preamble);
  return blocks.map(b => ({ title: b.title, body: b.lines.join('\n').trim() })).filter(b => b.body);
}

/**
 * Puts each session on a date. `mondayISO` is the Monday of the first week. A single session with no day named
 * lands on `fallbackISO` (the date the coach picked); several are spread through the week.
 */
export function placeOnDates(parsed, mondayISO, fallbackISO) {
  const out = [];
  const total = parsed.weeks.reduce((n, wk) => n + wk.days.length, 0);
  parsed.weeks.forEach((wk, wi) => {
    const undated = wk.days.filter(d => d.weekday == null);
    wk.days.forEach(d => {
      let date;
      if (d.weekday != null) date = addDaysISO(mondayISO, wi * 7 + d.weekday);
      else if (total === 1) date = fallbackISO;
      else {
        const k = undated.indexOf(d);
        const slots = SPREAD[Math.min(undated.length, 7)];
        date = addDaysISO(mondayISO, wi * 7 + slots[k % slots.length]);
      }
      out.push({ week: wi + 1, weekday: d.weekday, date, label: d.label, exercises: d.exercises, notes: d.notes });
    });
  });
  return out;
}
