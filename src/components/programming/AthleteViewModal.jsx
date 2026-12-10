import { lazy, Suspense, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { usePlannedWeekDetail } from '../../hooks/usePlannedWeekDetail';
import { addDaysISO, mondayOfISO } from '../../utils/blockHelpers';
import SessionCard from '../athlete-app/SessionCard';

const SessionLogger = lazy(() => import('../athlete-app/SessionLogger'));

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const at = (iso) => new Date(`${iso}T12:00:00`);

/**
 * What the athlete's training screen shows, for a coach signed in as themselves. Uses the same data and
 * session card as the athlete app. Look only until the coach switches on "Log as …"; then Start opens the athlete's
 * own session logger, writing to the athlete's log (staff are allowed to; no sign-in as the athlete is involved).
 */
export default function AthleteViewModal({ athlete, onClose }) {
  const todayISO = new Date().toLocaleDateString('en-CA');
  const [selectedISO, setSelectedISO] = useState(todayISO);
  const monday = mondayOfISO(selectedISO);
  const days = Array.from({ length: 7 }, (_, i) => addDaysISO(monday, i));

  const { planned, loading, error } = usePlannedWeekDetail(athlete.id, days[0], days[6]);

  const [logAs, setLogAs] = useState(false);
  const [activeLogger, setActiveLogger] = useState(null);
  const [logTick, setLogTick] = useState(0);   // bumps when a session is finished, to refresh the ticks
  const firstName = (athlete.name || 'them').split(' ')[0];

  const [completedIds, setCompletedIds] = useState(() => new Set());
  useEffect(() => {
    if (!planned.length) { setCompletedIds(new Set()); return undefined; }
    let cancelled = false;
    supabase.from('session_logs').select('planned_session_id')
      .in('planned_session_id', planned.map(p => p.id)).not('completed_at', 'is', null)
      .then(({ data }) => { if (!cancelled) setCompletedIds(new Set((data || []).map(d => d.planned_session_id))); });
    return () => { cancelled = true; };
  }, [planned, logTick]);

  const onDay = (iso) => planned.filter(p => p.planned_date === iso)
    .sort((a, b) => (a.session_order ?? 0) - (b.session_order ?? 0));
  const sessions = onDay(selectedISO);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3" style={{ backgroundColor: 'rgba(0,0,0,0.5)' }} onClick={onClose}>
      <div role="dialog" aria-label="Athlete view" onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[400px] h-[92vh] flex flex-col rounded-3xl overflow-hidden shadow-2xl bg-ink-50">
        <div className="flex items-center gap-2 px-4 py-3 bg-white border-b border-ink-100">
          <Eye size={16} className="text-gold-600 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-body font-bold text-ink-900 truncate">{athlete.name}</p>
            <p className="text-micro uppercase font-bold text-ink-400">{logAs ? `Logging as ${firstName}` : 'Athlete view · look only'}</p>
          </div>
          <button onClick={() => setLogAs(!logAs)} aria-pressed={logAs}
            className={`px-2.5 py-1.5 rounded-lg text-micro font-bold border ${logAs ? 'bg-gold-500 border-gold-500 text-white' : 'bg-white border-ink-200 text-ink-600'}`}>
            {logAs ? 'Look only' : `Log as ${firstName}`}
          </button>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded hover:bg-ink-100"><X size={18} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          <div className="flex items-center justify-between">
            <button onClick={() => setSelectedISO(addDaysISO(selectedISO, -7))} aria-label="Previous week"
              className="w-9 h-9 rounded-lg flex items-center justify-center bg-white border border-ink-200 text-ink-600">
              <ChevronLeft size={18} />
            </button>
            <p className="text-body font-semibold text-ink-900">{at(monday).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</p>
            <button onClick={() => setSelectedISO(addDaysISO(selectedISO, 7))} aria-label="Next week"
              className="w-9 h-9 rounded-lg flex items-center justify-center bg-white border border-ink-200 text-ink-600">
              <ChevronRight size={18} />
            </button>
          </div>

          <div className="flex gap-1.5">
            {days.map((iso, i) => {
              const on = iso === selectedISO;
              return (
                <button key={iso} onClick={() => setSelectedISO(iso)}
                  className={`flex-1 flex flex-col items-center py-2 rounded-xl border ${on ? 'bg-gold-500 border-gold-500' : 'bg-white border-ink-200'}`}>
                  <span className={`text-micro font-bold uppercase ${on ? 'text-white' : 'text-ink-400'}`}>{DAY_LABELS[i]}</span>
                  <span className={`text-body font-bold mt-0.5 ${on ? 'text-white' : iso === todayISO ? 'text-gold-600' : 'text-ink-900'}`}>{at(iso).getDate()}</span>
                  <span className="flex gap-0.5 mt-1 h-1">
                    {onDay(iso).map(s => <span key={s.id} className={`w-1 h-1 rounded-full ${on ? 'bg-white' : 'bg-gold-500'}`} />)}
                  </span>
                </button>
              );
            })}
          </div>

          {loading ? (
            <p className="text-meta text-ink-500 text-center py-10">Loading…</p>
          ) : error ? (
            <p className="text-meta text-red-600 text-center py-10">Couldn’t load their sessions. Close and try again.</p>
          ) : sessions.length === 0 ? (
            <div className="rounded-xl p-6 text-center bg-white border border-ink-100 shadow-card">
              <p className="text-body font-semibold text-ink-800">Rest day</p>
              <p className="text-meta mt-1.5 text-ink-500">Nothing is planned for them on this day.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {sessions.map((s, i) => (
                // Keyed by day too, so a single session opens by itself as it does for the athlete.
                <SessionCard key={`${selectedISO}-${s.id}`} session={s} index={i} readOnly={!logAs} onStart={setActiveLogger}
                  defaultOpen={sessions.length === 1} isCompleted={completedIds.has(s.id)} />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Its own wrapper: clicks in the logger must not reach the backdrop above, which closes this panel. */}
      {activeLogger && (
        <div onClick={(e) => e.stopPropagation()}>
          <Suspense fallback={null}>
            <SessionLogger
              session={activeLogger}
              athleteId={athlete.id}
              onClose={(didFinish) => { setActiveLogger(null); if (didFinish) setLogTick((t) => t + 1); }}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
