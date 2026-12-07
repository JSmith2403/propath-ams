import { useState } from 'react';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { loadSkeleton } from '../../../lib/loadSkeleton';
import { addDaysISO, mondayOfISO, nextMondayISO, parseDate } from '../../../utils/blockHelpers';
import { CATEGORIES, LEVELS, SKELETONS, WEEK_LABELS, doseFor, exerciseFor, swapKey } from '../../../utils/skeletons';
import { useAthleteOptions } from './AssignTab';

const CARD = { backgroundColor: '#fff', border: '1px solid #e5e7eb' };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const restText = (s) => (s < 120 ? `${s} s` : `${s / 60} min`);
const loadText = ({ type, target }) => (type === 'percent_1rm' ? `${target}% 1RM` : type === 'rpe' ? `RPE ${target}` : target);
const shortDate = (iso) => parseDate(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

function Pill({ on, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className="rounded-full px-3 py-1.5 text-xs font-semibold border"
      style={on
        ? { backgroundColor: '#7a6748', borderColor: '#7a6748', color: '#fff' }
        : { backgroundColor: '#fff', borderColor: '#e5e7eb', color: '#374151' }}
    >
      {children}
    </button>
  );
}

function Choice({ label, options, value, onChange }) {
  return (
    <div>
      <div className="text-[11px] font-bold mb-1.5" style={{ color: '#6b7280' }}>{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o, i) => <Pill key={o} on={i === value} onClick={() => onChange(i)}>{o}</Pill>)}
      </div>
    </div>
  );
}

/** Skeleton programmes by quality; opening one shows its sessions and loads it onto an athlete. */
export default function SkeletonsTab() {
  const [openId, setOpenId] = useState(null);
  const skeleton = SKELETONS.find((s) => s.id === openId);
  if (skeleton) return <SkeletonDetail skeleton={skeleton} onBack={() => setOpenId(null)} />;

  return (
    <div className="space-y-6">
      {CATEGORIES.map((category) => {
        const list = SKELETONS.filter((s) => s.category === category);
        return (
          <section key={category}>
            <h3 className="text-sm font-bold mb-2" style={{ color: '#1C1C1C' }}>{category}</h3>
            {list.length === 0 ? (
              <p className="text-xs" style={{ color: '#9ca3af' }}>None yet.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {list.map((s) => (
                  <button key={s.id} type="button" onClick={() => setOpenId(s.id)} className="rounded-xl p-4 text-left hover:shadow-sm" style={CARD}>
                    <div className="text-sm font-bold" style={{ color: '#1C1C1C' }}>{s.name}</div>
                    <div className="text-[11px] mt-1" style={{ color: '#6b7280' }}>{s.days.map((d) => d.name).join(' · ')}</div>
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function SkeletonDetail({ skeleton, onBack }) {
  const [level, setLevel] = useState(1);
  const [week, setWeek] = useState(0);
  const [dayIndex, setDayIndex] = useState(0);
  const [swaps, setSwaps] = useState({});
  const [openSwap, setOpenSwap] = useState('');
  const day = skeleton.days[dayIndex];

  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-xs font-bold" style={{ color: '#7a6748' }}>
        <ArrowLeft size={13} /> All skeletons
      </button>
      <div>
        <h3 className="text-base font-bold" style={{ color: '#1C1C1C' }}>{skeleton.category} | {skeleton.name}</h3>
        <p className="text-xs mt-1 max-w-2xl" style={{ color: '#6b7280' }}>{skeleton.summary}</p>
      </div>
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <Choice label="Training experience" options={LEVELS} value={level} onChange={(i) => { setLevel(i); setOpenSwap(''); }} />
        <Choice label="Week" options={WEEK_LABELS.map((w, i) => `${i + 1} ${w}`)} value={week} onChange={setWeek} />
        <Choice label="Session" options={skeleton.days.map((d, i) => `Day ${i + 1}: ${d.name}`)} value={dayIndex} onChange={(i) => { setDayIndex(i); setOpenSwap(''); }} />
      </div>

      <div className="flex flex-wrap gap-4 items-start">
        <div className="rounded-xl overflow-hidden min-w-0" style={{ ...CARD, flex: '999 1 440px' }}>
          {day.slots.map((s) => {
            const name = exerciseFor(s, dayIndex, level, swaps);
            const dose = doseFor(s, level, week);
            const open = openSwap === s.code;
            return (
              <div key={s.code} className="px-4 py-3 border-b border-gray-100 last:border-b-0">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold text-white shrink-0" style={{ backgroundColor: '#7a6748' }}>{s.code}</span>
                  <div style={{ flex: '1 1 180px' }}>
                    <div className="text-[11px] font-bold" style={{ color: '#437E8D' }}>{s.block}: {s.focus}</div>
                    <div className="text-sm font-bold" style={{ color: '#1C1C1C' }}>{name}</div>
                    <div className="text-[11px]" style={{ color: '#6b7280' }}>{s.cue}</div>
                  </div>
                  <div style={{ minWidth: 150 }}>
                    <div className="text-sm font-bold" style={{ color: '#1C1C1C' }}>{dose.sets} × {dose.reps}</div>
                    <div className="text-[11px]" style={{ color: '#6b7280' }}>{loadText(dose)} · rest {restText(dose.rest)}</div>
                  </div>
                  <button type="button" onClick={() => setOpenSwap(open ? '' : s.code)} aria-expanded={open} className="rounded-lg border border-gray-200 px-3 py-2 text-xs font-bold">
                    {open ? 'Close' : 'Swap'}
                  </button>
                </div>
                {open && (
                  <div className="flex flex-wrap gap-1.5 mt-2 pl-11">
                    {s.options[level].map((o) => (
                      <Pill key={o} on={o === name} onClick={() => { setSwaps({ ...swaps, [swapKey(dayIndex, s.code, level)]: o }); setOpenSwap(''); }}>{o}</Pill>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <UseAsBase skeleton={skeleton} level={level} swaps={swaps} />
      </div>
    </div>
  );
}

function UseAsBase({ skeleton, level, swaps }) {
  const { athletes, loading } = useAthleteOptions();
  const [athleteId, setAthleteId] = useState('');
  const [startMonday, setStartMonday] = useState(nextMondayISO);
  const [weekdays, setWeekdays] = useState([1, 4]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // What was last loaded, so the same choice can't be loaded twice by a second click.
  const [done, setDone] = useState(null);

  const choice = JSON.stringify([level, swaps, athleteId, startMonday, weekdays]);
  const loaded = done?.choice === choice;
  const needed = skeleton.days.length;
  const ready = !!athleteId && !!startMonday && weekdays.length === needed && !busy && !loaded;

  const toggleDay = (n) => setWeekdays(weekdays.includes(n) ? weekdays.filter((x) => x !== n) : [...weekdays, n].sort((a, b) => a - b));

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await loadSkeleton({ skeleton, level, swaps, athleteId, startMonday, weekdays });
      const name = athletes.find((a) => a.id === athleteId)?.name || 'the athlete';
      setDone({ choice, text: `${res.sessions} sessions added for ${name}, starting ${shortDate(startMonday)}.` });
    } catch (e) {
      setError(e?.message || 'Could not load the skeleton.');
    }
    setBusy(false);
  };

  return (
    <div className="rounded-xl p-4 space-y-3" style={{ ...CARD, flex: '1 1 280px' }}>
      <h4 className="text-sm font-bold" style={{ color: '#1C1C1C' }}>Use as a base</h4>
      <label className="block text-[11px] font-bold" style={{ color: '#6b7280' }}>
        Athlete
        <select value={athleteId} onChange={(e) => setAthleteId(e.target.value)} className="mt-1 w-full rounded border border-gray-200 px-2 py-2 text-sm font-normal bg-white">
          <option value="">{loading ? 'Loading…' : 'Choose an athlete'}</option>
          {[...athletes].sort((a, b) => a.name.localeCompare(b.name)).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      <label className="block text-[11px] font-bold" style={{ color: '#6b7280' }}>
        First week
        <input type="date" value={startMonday} onChange={(e) => setStartMonday(e.target.value ? mondayOfISO(e.target.value) : '')} className="mt-1 w-full rounded border border-gray-200 px-2 py-2 text-sm font-normal" />
      </label>
      {startMonday && (
        <p className="text-[11px]" style={{ color: '#6b7280' }}>Runs {shortDate(startMonday)} to {shortDate(addDaysISO(startMonday, WEEK_LABELS.length * 7 - 1))}.</p>
      )}
      <div>
        <div className="text-[11px] font-bold mb-1.5" style={{ color: '#6b7280' }}>Training days (choose {needed})</div>
        <div className="flex flex-wrap gap-1.5">
          {DAYS.map((d, i) => <Pill key={d} on={weekdays.includes(i + 1)} onClick={() => toggleDay(i + 1)}>{d}</Pill>)}
        </div>
        {weekdays.length === needed && (
          <p className="text-[11px] mt-1.5" style={{ color: '#6b7280' }}>
            {skeleton.days.map((d, i) => `${DAYS[weekdays[i] - 1]}: ${d.name}`).join(' · ')}
          </p>
        )}
      </div>
      <button type="button" onClick={load} disabled={!ready} className="w-full rounded-lg py-3 text-sm font-bold text-white disabled:opacity-40" style={{ backgroundColor: '#1C1C1C' }}>
        {busy ? 'Loading onto calendar…' : loaded ? 'Loaded' : `Load ${needed * WEEK_LABELS.length} sessions`}
      </button>
      {error && <p role="alert" className="text-xs" style={{ color: '#b91c1c' }}>{error}</p>}
      {loaded && (
        <p role="status" className="flex gap-2 text-xs rounded-lg p-3" style={{ backgroundColor: 'rgba(67,126,141,0.08)', color: '#063b50' }}>
          <CheckCircle2 size={14} className="shrink-0 mt-0.5" /> {done.text} Open their calendar to adjust.
        </p>
      )}
      <p className="text-[11px]" style={{ color: '#9ca3af' }}>They get their own copy with your swaps. Editing it never changes the skeleton.</p>
    </div>
  );
}
