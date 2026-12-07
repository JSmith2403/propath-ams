import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext, DragOverlay, PointerSensor, TouchSensor,
  useDraggable, useDroppable, useSensor, useSensors,
} from '@dnd-kit/core';
import {
  ArrowLeftRight, CheckSquare, ChevronLeft, ChevronRight, ClipboardPaste, Copy,
  MoreVertical, Plus, RotateCcw, Square, StickyNote, Trash2, X,
} from 'lucide-react';
import { addDaysISO, parseDate, toISO } from '../../utils/blockHelpers';
import { usePlannedWeekDetail } from '../../hooks/usePlannedWeekDetail';
import { useAttendanceForRange } from '../../hooks/useSessionAttendance';
import {
  replaceExerciseFromWeek,
  clearExerciseOverrideFromWeek,
} from '../../utils/programmeTemplates';
import {
  movePlannedSession,
  copyPlannedSession,
  pastePlannedSessions,
  copyToBoard,
  undoPastedSessions,
  deletePlannedSession,
  bulkDeletePlannedSessions,
} from '../../hooks/usePlannedSessionMutations';
import ExercisePicker from './programme/builder/ExercisePicker';
import AddSessionPopover from './AddSessionPopover';
import BulkActionBar     from './BulkActionBar';
import { useWeekBoard, setWeekBoard } from '../../hooks/useWeekBoard';
import { buildSessionClipboard, clipboardLabel, planPaste, planPasteOnDay } from '../../utils/weekClipboard';

// Letter accents for grouped exercises. Soft pastel tints so the
// letter chip reads as metadata not a primary control. Cycles for >5.
const LETTER_TINTS = [
  { bg: 'rgba(34,197,94,0.12)',  fg: '#15803d' }, // A — green
  { bg: 'rgba(59,130,246,0.12)', fg: '#1d4ed8' }, // B — blue
  { bg: 'rgba(236,72,153,0.12)', fg: '#a21670' }, // C — pink
  { bg: 'rgba(245,158,11,0.16)', fg: '#a16207' }, // D — amber
  { bg: 'rgba(239,68,68,0.12)',  fg: '#b91c1c' }, // E — red
  { bg: 'rgba(20,184,166,0.12)', fg: '#0f766e' }, // F — teal
];

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// Long-press threshold (ms) after which a held card arms COPY mode.
// Tuned to feel intentional without being annoying — comfortably longer
// than a mistap, short enough that you don't second-guess yourself.
const COPY_HOLD_MS = 550;

function startOfWeekMon(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const dow = d.getDay();
  const offset = (dow + 6) % 7; // Mon=0..Sun=6
  d.setDate(d.getDate() - offset);
  return d;
}

function formatTarget(value, type) {
  if (value == null || value === '') return '';
  switch (type) {
    case 'kg':            return `${value}kg`;
    case 'percent_1rm':   return `${value}%`;
    case 'rpe':           return `RPE ${value}`;
    case 'rir':           return `RIR ${value}`;
    case 'velocity_zone': return value;
    case 'time':          return value;
    case 'band_colour':   return value;
    default:              return String(value);
  }
}

/**
 * AthleteWeekViewV2 — variant behind the
 * `calendar_deemphasised_empty_days` feature flag (on by default).
 *
 * Adds intuitive drag-and-drop session rearrangement on top of the
 * V2 day-fade behaviour:
 *
 *   - Drag a session card to another day      → MOVES it.
 *   - Hold a card ~0.5s (gold glow) then drag → COPIES (reuses)
 *     the same session template on the new day. Original stays put.
 *   - Trash icon on each card                 → confirm-then-delete.
 *
 * Click-to-open still works because the drag sensor requires 8px of
 * movement (or 200ms hold on touch) before activating. Quick taps
 * fall through to the existing builder open flow.
 *
 * All mutations hit planned_sessions for the SINGLE athlete being
 * viewed — squad-wide moves are intentionally out of scope.
 */
export default function AthleteWeekViewV2({
  athlete,
  viewDate,
  onChangeDate,
  onChangeView,
  onClickPlanned,
  hideToolbar = false,
  hideCompleted = false,
  dimCompletedIds = null,
  // Optional: () => void — fired alongside this view's own internal
  // refresh after any successful mutation (move/copy/delete/add), so a
  // parent showing a *different* view of the same planned_sessions
  // (e.g. the month calendar) can refetch and stay in sync.
  onChanged = null,
  // Bumped by a parent that rewrote this athlete's programme elsewhere
  // (e.g. the block builder) so this view refetches without a reload.
  externalRefreshKey = 0,
}) {
  const weekStart = useMemo(() => startOfWeekMon(viewDate), [viewDate]);
  const days = useMemo(() => {
    const first = toISO(weekStart);
    return Array.from({ length: 7 }, (_, i) => addDaysISO(first, i));
  }, [weekStart]);

  const fromISO = days[0];
  const toISO_  = days[6];

  const [refreshTick, setRefreshTick] = useState(0);
  const refresh = useCallback(() => setRefreshTick(n => n + 1), []);
  const attendanceById = useAttendanceForRange([athlete.id], fromISO, toISO_, refreshTick + externalRefreshKey);
  const { planned, loading } = usePlannedWeekDetail(athlete.id, fromISO, toISO_, refreshTick + externalRefreshKey);

  // ── Replace-from-week state (unchanged) ─────────────────────────
  const [replaceTarget, setReplaceTarget] = useState(null);
  const handleReplaceConfirm = async (libRow) => {
    if (!replaceTarget) return;
    const { exercise } = replaceTarget;
    const res = await replaceExerciseFromWeek({
      sessionExerciseId: exercise.session_exercise_id,
      fromWeek:          exercise.week_number,
      newExerciseId:     libRow.id,
    });
    setReplaceTarget(null);
    if (res.ok) { refresh(); onChanged && onChanged(); }
    else        console.error('[AthleteWeekViewV2] replace failed', res.error);
  };
  const handleClearOverride = async (exercise) => {
    const res = await clearExerciseOverrideFromWeek({
      sessionExerciseId: exercise.session_exercise_id,
      fromWeek:          exercise.week_number,
    });
    if (res.ok) { refresh(); onChanged && onChanged(); }
  };

  // ── DnD + delete state ──────────────────────────────────────────
  // Sensor activation constraints serve two jobs:
  //   - PointerSensor distance:8 keeps click-to-open intact (the card
  //     only starts dragging once the cursor has actually travelled).
  //   - TouchSensor delay:200 leaves the page scrollable on phones —
  //     flick-scroll doesn't accidentally pick up a card.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor,   { activationConstraint: { delay: 200, tolerance: 6 } }),
  );

  // armedCopyId — the session.id whose long-press timer has fired.
  // On drop, if active.id matches, we copy instead of move. Stored as
  // both ref + state so the drag-end handler reads fresh data while
  // the SessionCard re-renders the gold glow.
  const [armedCopyId, setArmedCopyId] = useState(null);
  const armedCopyRef = useRef(null);
  const armCopy = useCallback((id) => {
    armedCopyRef.current = id;
    setArmedCopyId(id);
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(15); } catch { /* ignore */ }
    }
  }, []);
  const disarmCopy = useCallback(() => {
    armedCopyRef.current = null;
    setArmedCopyId(null);
  }, []);

  // activeDrag — kept so the DragOverlay can render a card-shaped
  // preview that follows the pointer / finger.
  const [activeDrag, setActiveDrag] = useState(null);

  // Confirm-delete modal payload + busy/toast state.
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null); // { kind: 'error'|'info', text }
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.undo ? 9000 : 3200);
    return () => clearTimeout(t);
  }, [toast]);

  // ── Selection / bulk-action state ──────────────────────────────
  // selectionMode toggles all drag/long-press wiring off and swaps the
  // card click handler for "toggle selection". The bottom action bar
  // renders whenever `selected.size > 0` regardless of mode flag so
  // exiting the mode also clears the bar.
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const toggleSelected = useCallback((id) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const clearSelection = useCallback(() => {
    setSelected(new Set());
    setSelectionMode(false);
  }, []);

  // ── Add Session popover state ──────────────────────────────────
  // addPopover = { dayISO, anchorRect } — fixed-position, follows the
  // viewport coordinates of the clicked empty-day hint.
  const [addPopover, setAddPopover] = useState(null);
  const openAddPopover = useCallback((dayISO, anchorEl) => {
    if (!anchorEl) return;
    const r = anchorEl.getBoundingClientRect();
    setAddPopover({
      dayISO,
      anchorRect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    });
  }, []);

  // ── Marquee / lasso selection ──────────────────────────────────
  // Desktop-only Finder-style rectangle select. While in selectionMode,
  // mousedown on empty grid space starts a rectangle that follows the
  // cursor. On mouseup, every SessionCard whose bounding box intersects
  // the rectangle gets ADDED to the selection (additive — won't clear
  // what's already chosen). Touch users use tap-to-toggle instead.
  const gridContainerRef = useRef(null);
  const cardRefs = useRef(new Map()); // sessionId → HTMLElement
  const [marquee, setMarquee] = useState(null); // { x1, y1, x2, y2 } in grid-local px

  const registerCardRef = useCallback((id, el) => {
    if (el) cardRefs.current.set(id, el);
    else    cardRefs.current.delete(id);
  }, []);

  // Begin marquee on mousedown over empty grid space. Skips when the
  // target is inside a session card, the add-session affordance, or
  // any interactive element so a click-to-toggle still works cleanly.
  const handleGridMouseDown = (e) => {
    if (!selectionMode) return;
    if (e.button !== 0) return; // left-click only
    if (e.target.closest('[data-session-card]')) return;
    if (e.target.closest('button')) return;
    const rect = gridContainerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setMarquee({ x1: x, y1: y, x2: x, y2: y });
    e.preventDefault();
  };

  // Document-level move + up so the cursor can drift outside the
  // grid mid-drag without dropping the marquee.
  useEffect(() => {
    if (!marquee) return;
    const onMove = (e) => {
      const rect = gridContainerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setMarquee(m => m && ({ ...m, x2: e.clientX - rect.left, y2: e.clientY - rect.top }));
    };
    const onUp = () => {
      // Resolve which cards intersect, additively select them
      const m = marquee;
      if (!m) return;
      const rect = gridContainerRef.current?.getBoundingClientRect();
      if (!rect) { setMarquee(null); return; }
      const box = {
        left:   Math.min(m.x1, m.x2),
        right:  Math.max(m.x1, m.x2),
        top:    Math.min(m.y1, m.y2),
        bottom: Math.max(m.y1, m.y2),
      };
      // Ignore tiny drags (treat as a stray click)
      const dragged = (box.right - box.left) > 4 || (box.bottom - box.top) > 4;
      if (dragged) {
        const next = new Set(selected);
        for (const [id, el] of cardRefs.current.entries()) {
          if (!el) continue;
          const cr = el.getBoundingClientRect();
          const cardLeft   = cr.left   - rect.left;
          const cardRight  = cr.right  - rect.left;
          const cardTop    = cr.top    - rect.top;
          const cardBottom = cr.bottom - rect.top;
          const intersects =
            cardLeft   < box.right  &&
            cardRight  > box.left   &&
            cardTop    < box.bottom &&
            cardBottom > box.top;
          if (intersects) next.add(id);
        }
        setSelected(next);
      }
      setMarquee(null);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, [marquee, selected]);

  const plannedByDate = useMemo(() => {
    const m = new Map();
    for (const p of planned) {
      if (hideCompleted && p.status === 'completed') continue;
      if (!m.has(p.planned_date)) m.set(p.planned_date, []);
      m.get(p.planned_date).push(p);
    }
    for (const list of m.values()) list.sort((a, b) => a.session_order - b.session_order);
    return m;
  }, [planned, hideCompleted]);

  // Flat lookup by session id for the DragOverlay.
  const sessionById = useMemo(() => {
    const m = new Map();
    for (const p of planned) m.set(p.id, p);
    return m;
  }, [planned]);

  const todayISO = toISO(new Date());

  const weekLabel = useMemo(() => {
    const start = parseDate(days[0]);
    const end   = parseDate(days[6]);
    const sameMonth = start.getMonth() === end.getMonth();
    const monthStart = start.toLocaleDateString('en-GB', { month: 'short' });
    const monthEnd   = end.toLocaleDateString('en-GB', { month: 'short' });
    if (sameMonth) {
      return `${monthStart} ${start.getFullYear()} · W${weekNumber(start)}`;
    }
    return `${monthStart}–${monthEnd} ${end.getFullYear()} · W${weekNumber(start)}`;
  }, [days]);

  const handlePrev  = () => onChangeDate(addDaysISOAsDate(days[0], -7));
  const handleNext  = () => onChangeDate(addDaysISOAsDate(days[0], +7));
  const handleToday = () => onChangeDate(new Date());

  // ── Bulk action handlers ───────────────────────────────────────
  const runBulkDelete = async () => {
    if (!selected.size) return;
    setBusy(true);
    const res = await bulkDeletePlannedSessions([...selected]);
    setBusy(false);
    setConfirmBulkDelete(false);
    if (!res.ok) {
      setToast({ kind: 'error', text: res.error?.message || 'Could not delete.' });
      return;
    }
    clearSelection();
    refresh(); onChanged && onChanged();
  };

  // ── Copy & paste ───────────────────────────────────────────────
  // One clipboard shared with the month view and every athlete: copy here, go to any week, paste.
  const board = useWeekBoard();

  const copySessions = (ids) => {
    const clip = buildSessionClipboard(
      ids.map(id => sessionById.get(id)).filter(Boolean)
        .map(x => ({ plannedId: x.id, dateISO: x.planned_date, name: x.session_name })),
      { athleteId: athlete.id, athleteName: athlete.name },
    );
    if (!clip) return;
    copyToBoard(clip);
    clearSelection();
    setToast({ kind: 'info', text: `Copied ${clipboardLabel(clip)}. Go to any week and paste.` });
  };

  const [pastingOn, setPastingOn] = useState(null);   // the day (or 'week') being pasted into, for the button label
  const runPaste = async (pairs, doneText, snapshot = null, where = null) => {
    if (!pairs.length || busy) return;
    setBusy(true);
    setPastingOn(where);
    const res = await pastePlannedSessions({ pairs, targetAthleteId: athlete.id, snapshot });
    if (!res.ok) await undoPastedSessions(res.created);   // don't leave half a paste behind
    setBusy(false);
    setPastingOn(null);
    refresh(); onChanged && onChanged();
    if (!res.ok) { setToast({ kind: 'error', text: res.error?.message || 'Could not paste.' }); return; }
    setToast({ kind: 'info', text: doneText(res.copied), undo: res.created });
  };

  const pasteIntoWeek = () => runPaste(planPaste(board, days[0]), n => `Pasted ${n} session${n === 1 ? '' : 's'} into this week.`, board.snapshot, 'week');
  const pasteOnDay = (dayISO) => runPaste(planPasteOnDay(board, dayISO), n => `Pasted ${n} session${n === 1 ? '' : 's'}.`, board.snapshot, dayISO);

  const undoPaste = async (created) => {
    setToast(null);
    const res = await undoPastedSessions(created);
    refresh(); onChanged && onChanged();
    setToast(res.ok ? { kind: 'info', text: 'Paste undone.' } : { kind: 'error', text: res.error?.message || 'Could not undo.' });
  };

  const runBulkRepeat = async () => {
    const pairs = [...selected].map(id => sessionById.get(id)).filter(x => x?.planned_date)
      .map(x => ({ plannedId: x.id, targetDateISO: addDaysISO(x.planned_date, 7) }));
    clearSelection();
    await runPaste(pairs, n => `Repeated ${n} session${n === 1 ? '' : 's'} next week.`);
  };

  // ── Drag handlers ───────────────────────────────────────────────
  const handleDragStart = (event) => {
    const id = event.active?.data?.current?.sessionId;
    if (id) setActiveDrag(id);
  };

  const handleDragCancel = () => {
    setActiveDrag(null);
    disarmCopy();
  };

  const handleDragEnd = async (event) => {
    const { active, over } = event;
    const sessionId = active?.data?.current?.sessionId;
    const fromDate  = active?.data?.current?.plannedDate;
    const toDate    = over?.data?.current?.dayISO;
    const wasCopy   = armedCopyRef.current === sessionId;

    setActiveDrag(null);
    disarmCopy();

    if (!sessionId || !toDate) return;
    // No-op move (dropped on the same day, no copy intent).
    if (!wasCopy && fromDate === toDate) return;

    setBusy(true);
    const res = wasCopy
      ? await copyPlannedSession(sessionId, toDate)
      : await movePlannedSession(sessionId, toDate);
    setBusy(false);
    if (!res.ok) {
      setToast({ kind: 'error', text: res.error?.message || 'Could not save change.' });
      return;
    }
    refresh(); onChanged && onChanged();
  };

  // ── Delete handler ──────────────────────────────────────────────
  const confirmDeleteRun = async () => {
    if (!confirmDelete) return;
    setBusy(true);
    const res = await deletePlannedSession(confirmDelete.id);
    setBusy(false);
    setConfirmDelete(null);
    if (!res.ok) {
      setToast({ kind: 'error', text: res.error?.message || 'Could not delete.' });
      return;
    }
    refresh(); onChanged && onChanged();
  };

  const activeSession = activeDrag ? sessionById.get(activeDrag) : null;

  return (
    <div
      className={hideToolbar ? 'bg-white relative' : 'rounded-xl bg-white relative'}
      style={hideToolbar ? undefined : { border: '1px solid #e5e7eb' }}
    >
      {/* Toolbar — hidden in embed mode */}
      {!hideToolbar && (
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
        <div className="flex items-center gap-1">
          <button onClick={handlePrev}  className="p-1.5 rounded hover:bg-gray-100 transition-colors" aria-label="Previous week">
            <ChevronLeft size={16} style={{ color: '#6b7280' }} />
          </button>
          <button
            onClick={handleToday}
            className="px-3 py-1 text-xs font-semibold rounded transition-colors"
            style={{ color: '#437E8D', border: '1px solid #437E8D', backgroundColor: 'white' }}
          >
            Today
          </button>
          <button onClick={handleNext} className="p-1.5 rounded hover:bg-gray-100 transition-colors" aria-label="Next week">
            <ChevronRight size={16} style={{ color: '#6b7280' }} />
          </button>
          <span className="ml-3 text-sm font-semibold" style={{ color: '#1C1C1C' }}>
            {weekLabel}
          </span>
        </div>

        <div className="flex items-center gap-1 rounded-md p-0.5" style={{ backgroundColor: '#f3f4f6' }}>
          <button
            onClick={() => onChangeView && onChangeView('month')}
            className="px-3 py-1 text-xs font-semibold rounded transition-colors"
            style={{ color: '#6b7280', backgroundColor: 'transparent' }}
          >
            Month
          </button>
          <button
            className="px-3 py-1 text-xs font-semibold rounded"
            style={{ color: '#1C1C1C', backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.06)' }}
          >
            Week
          </button>
        </div>
      </div>
      )}

      {replaceTarget && (
        <ExercisePicker
          sessionLabel={`Replace ${replaceTarget.exercise.name} from Wk ${replaceTarget.exercise.week_number}`}
          onAdd={handleReplaceConfirm}
          onClose={() => setReplaceTarget(null)}
        />
      )}

      {/* Compact action strip — always visible above the grid even
          in embed mode (hideToolbar=true) because that's where the
          coach lives most of the time. Hosts the Select / Cancel
          toggle for bulk multi-select mode. */}
      <div
        className="flex items-center gap-2 px-3 py-1.5 border-b text-[11px]"
        style={{ backgroundColor: '#fafafa', borderColor: '#f3f4f6' }}
      >
        {selectionMode ? (
          <>
            <button
              onClick={clearSelection}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded transition-colors"
              style={{ color: '#6b7280', backgroundColor: '#fff', border: '1px solid #e5e7eb' }}
            >
              <X size={11} /> Cancel
            </button>
            <span className="text-[10px] font-semibold" style={{ color: '#A58D69' }}>
              Tap sessions, or drag a box across them · {selected.size} chosen
            </span>
          </>
        ) : (
          <button
            onClick={() => setSelectionMode(true)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded transition-colors hover:bg-white"
            style={{ color: '#6b7280', backgroundColor: 'transparent', border: '1px solid #e5e7eb' }}
            title="Multi-select sessions"
          >
            <CheckSquare size={11} /> Select
          </button>
        )}
        {!selectionMode && planned.length > 0 && (
          <button
            onClick={() => copySessions(planned.map(x => x.id))}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded transition-colors hover:bg-white"
            style={{ color: '#6b7280', border: '1px solid #e5e7eb' }}
          >
            <Copy size={11} /> Copy week
          </button>
        )}
        {board && !selectionMode && (
          <div className="ml-auto flex items-center gap-2 min-w-0">
            <span className="font-semibold truncate" style={{ color: '#2f5f6c' }}>
              Copied: {clipboardLabel(board)}{board.sourceAthleteId !== athlete.id && board.sourceAthleteName ? ` from ${board.sourceAthleteName}` : ''}
            </span>
            <button
              onClick={pasteIntoWeek}
              disabled={busy}
              className="px-2.5 py-0.5 rounded font-bold text-white disabled:opacity-50 whitespace-nowrap"
              style={{ backgroundColor: '#437E8D' }}
            >
              {pastingOn === 'week' ? 'Pasting…' : 'Paste into this week'}
            </button>
            <button onClick={() => setWeekBoard(null)} aria-label="Clear copied sessions" className="text-gray-400 hover:text-gray-700"><X size={13} /></button>
          </div>
        )}
      </div>

      <DndContext
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        {/* Hint strip — only when a card is armed for copy, so we
            don't crowd the UI in steady state. */}
        {armedCopyId && (
          <div
            className="px-4 py-1.5 text-[10px] font-semibold uppercase tracking-widest border-b flex items-center gap-1.5"
            style={{
              color: '#A58D69',
              backgroundColor: 'rgba(165,141,105,0.08)',
              borderColor: 'rgba(165,141,105,0.25)',
            }}
          >
            <Copy size={11} />
            Copy mode — drop on a day to duplicate this session
          </div>
        )}

        <div
          ref={gridContainerRef}
          onMouseDown={handleGridMouseDown}
          className="grid items-start relative"
          style={{
            // Columns stay STABLE during drag. Previously empty days
            // grew from 0.5fr → 0.75fr while a drag was in flight,
            // which pushed every other column around the moment the
            // user picked a card up — felt chaotic. Empty days are
            // still droppable; they just keep their compact width.
            gridTemplateColumns: days
              .map(dayISO => {
                // Use the in-memory session list directly (don't gate on
                // `loading`) so the column widths stay stable during a
                // refresh tick. Previously a refetch flipped every
                // populated day to look "empty" momentarily → flash.
                const isEmpty = (plannedByDate.get(dayISO) || []).length === 0;
                return isEmpty ? '0.5fr' : '1fr';
              })
              .join(' '),
            minHeight: 120,
            cursor: selectionMode ? 'crosshair' : undefined,
            userSelect: marquee ? 'none' : undefined,
          }}
        >
          {/* Marquee overlay — only rendered while a lasso is in flight */}
          {marquee && (
            <div
              className="absolute pointer-events-none"
              style={{
                left:   Math.min(marquee.x1, marquee.x2),
                top:    Math.min(marquee.y1, marquee.y2),
                width:  Math.abs(marquee.x2 - marquee.x1),
                height: Math.abs(marquee.y2 - marquee.y1),
                backgroundColor: 'rgba(165,141,105,0.12)',
                border: '1.5px dashed #A58D69',
                borderRadius: 3,
                zIndex: 5,
              }}
            />
          )}
          {days.map((dayISO, i) => {
            const sessions = plannedByDate.get(dayISO) || [];
            const isToday = dayISO === todayISO;
            const d = parseDate(dayISO);
            // Don't gate on `loading` here either — see the column-width
            // calc above. During a refetch, `planned` still holds the
            // previous data, so cards stay visible until the new data
            // arrives. Zero flash, zero layout shift.
            const isEmpty = sessions.length === 0;

            return (
              <DroppableDay
                key={dayISO}
                dayISO={dayISO}
                isEmpty={isEmpty}
                isToday={isToday}
                isLast={i === 6}
                dragInProgress={!!activeDrag}
              >
                <div
                  className="px-3 py-2"
                  style={{
                    borderBottom: isEmpty ? 'none' : '1px solid #f3f4f6',
                    backgroundColor: !isEmpty && isToday
                      ? 'rgba(67,126,141,0.06)'
                      : 'transparent',
                    opacity: isEmpty ? 0.65 : 1,
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: '#9ca3af' }}>
                      {DAY_LABELS[i]}
                    </span>
                    <span className="text-[13px] font-bold tabular-nums" style={{ color: isToday ? '#437E8D' : '#1C1C1C' }}>
                      {d.getDate()}
                    </span>
                  </div>
                </div>

                {board && !selectionMode && !activeDrag && (
                  <button
                    onClick={() => pasteOnDay(dayISO)}
                    disabled={busy}
                    className="mx-2 mt-1.5 flex items-center justify-center gap-1 px-2 py-1 rounded border text-[10px] font-semibold disabled:opacity-50 hover:bg-white"
                    style={{ borderColor: '#437E8D', color: '#437E8D', borderStyle: 'dashed' }}
                  >
                    <ClipboardPaste size={10} /> {pastingOn === dayISO ? 'Pasting…' : 'Paste here'}
                  </button>
                )}

                {!isEmpty && (
                  <div className="flex-1 px-2 py-2 space-y-2 relative">
                    {sessions.map(s => {
                      const dim = (dimCompletedIds && dimCompletedIds.has(s.id))
                        || (s.status === 'completed' && !hideCompleted);
                      // In selection mode, render a plain selectable
                      // card (no drag, no long-press) so taps toggle
                      // the checkbox cleanly.
                      if (selectionMode) {
                        return (
                          <SelectableSessionCard
                            key={s.id}
                            session={s}
                            dim={dim}
                            checked={selected.has(s.id)}
                            onToggle={() => toggleSelected(s.id)}
                            registerRef={(el) => registerCardRef(s.id, el)}
                          />
                        );
                      }
                      return (
                        <DraggableSessionCard
                          key={s.id}
                          session={s}
                          dim={dim}
                          armed={armedCopyId === s.id}
                          isDraggingThis={activeDrag === s.id}
                          onArmCopy={() => armCopy(s.id)}
                          onClick={() => onClickPlanned && onClickPlanned(s)}
                          onRequestReplace={(item) => setReplaceTarget({ exercise: item, sessionName: s.session_name })}
                          onClearOverride={(item) => handleClearOverride(item)}
                          onRequestDelete={() => setConfirmDelete(s)}
                          attendance={attendanceById[s.id]}
                        />
                      );
                    })}
                    {/* + button under the existing sessions so the coach
                        can stack a second session on a day that already
                        has one. Hidden in selection mode. */}
                    {!selectionMode && (
                      <button
                        onClick={(e) => openAddPopover(dayISO, e.currentTarget)}
                        className="w-full mt-1 flex items-center justify-center gap-1 px-2 py-1 rounded border text-[10px] italic transition-colors hover:border-gold-300 hover:bg-gold-50/40"
                        style={{ borderColor: '#e5e7eb', borderStyle: 'dashed', color: '#9ca3af' }}
                      >
                        <Plus size={10} /> Add session
                      </button>
                    )}
                  </div>
                )}

                {isEmpty && (
                  <div className="px-3 pb-2">
                    {activeDrag ? (
                      <div
                        className="text-[10px] italic select-none"
                        style={{ color: '#A58D69' }}
                      >
                        Drop here →
                      </div>
                    ) : !selectionMode ? (
                      <button
                        onClick={(e) => openAddPopover(dayISO, e.currentTarget)}
                        className="text-[10px] italic select-none transition-opacity opacity-40 hover:opacity-100"
                        style={{ color: '#A58D69' }}
                      >
                        + Add session
                      </button>
                    ) : null}
                  </div>
                )}
              </DroppableDay>
            );
          })}
        </div>

        {/* Drag preview — a low-fi card silhouette that follows the
            pointer. Keeping it minimal so the underlying grid stays
            visible. Tilt + gold ring during copy mode. */}
        <DragOverlay dropAnimation={null}>
          {activeSession ? (
            <div
              className="rounded-lg shadow-xl"
              style={{
                width: 200,
                backgroundColor: '#fff',
                border: armedCopyId === activeSession.id
                  ? '2px solid #A58D69'
                  : '1px solid #437E8D',
                transform: 'rotate(-2deg)',
              }}
            >
              <div
                className="px-2.5 py-1.5 border-b border-gray-100 text-[11px] font-bold truncate"
                style={{ color: '#1C1C1C' }}
              >
                {activeSession.session_name}
              </div>
              <div className="px-2 py-1.5 text-[10px]" style={{ color: '#6b7280' }}>
                {armedCopyId === activeSession.id ? 'Copy →' : 'Move →'}
              </div>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* Add Session popover — opens from the empty-day "+ Add session"
          hint, or from the small dashed button under existing sessions. */}
      {addPopover && (
        <AddSessionPopover
          athleteId={athlete.id}
          targetDateISO={addPopover.dayISO}
          anchorRect={addPopover.anchorRect}
          onClose={() => setAddPopover(null)}
          onAdded={() => { setAddPopover(null); refresh(); onChanged && onChanged(); }}
        />
      )}

      {/* Bulk action bar — appears whenever something's selected. */}
      <BulkActionBar
        count={selected.size}
        disabled={busy}
        onCancel={clearSelection}
        onRepeat={runBulkRepeat}
        onCopy={() => copySessions([...selected])}
        onDelete={() => setConfirmBulkDelete(true)}
      />

      {/* Bulk delete confirm modal */}
      {confirmBulkDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
          onClick={() => !busy && setConfirmBulkDelete(false)}
        >
          <div
            className="rounded-xl bg-white w-full max-w-sm p-5"
            style={{ border: '1px solid #e5e7eb', boxShadow: '0 24px 48px rgba(0,0,0,0.18)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3 mb-3">
              <span
                className="shrink-0 inline-flex items-center justify-center rounded-full"
                style={{ width: 36, height: 36, backgroundColor: 'rgba(220,38,38,0.10)' }}
              >
                <Trash2 size={16} style={{ color: '#dc2626' }} />
              </span>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-bold" style={{ color: '#1C1C1C' }}>
                  Delete {selected.size} session{selected.size === 1 ? '' : 's'}?
                </h3>
                <p className="text-xs mt-1" style={{ color: '#6b7280' }}>
                  Removes the selected planned sessions from{' '}
                  <span className="font-semibold">{athlete.first_name || athlete.name || 'this athlete'}</span>'s
                  plan. Session templates stay available to re-add later.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={() => setConfirmBulkDelete(false)}
                disabled={busy}
                className="px-3 py-1.5 text-xs font-semibold rounded transition-colors disabled:opacity-50"
                style={{ color: '#6b7280', border: '1px solid #e5e7eb', backgroundColor: '#fff' }}
              >
                Cancel
              </button>
              <button
                onClick={runBulkDelete}
                disabled={busy}
                className="px-3 py-1.5 text-xs font-semibold rounded transition-colors disabled:opacity-50"
                style={{ color: '#fff', backgroundColor: '#dc2626' }}
              >
                {busy ? 'Deleting…' : `Delete ${selected.size}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm-delete modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.4)' }}
          onClick={() => !busy && setConfirmDelete(null)}
        >
          <div
            className="rounded-xl bg-white w-full max-w-sm p-5"
            style={{ border: '1px solid #e5e7eb', boxShadow: '0 24px 48px rgba(0,0,0,0.18)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3 mb-3">
              <span
                className="shrink-0 inline-flex items-center justify-center rounded-full"
                style={{ width: 36, height: 36, backgroundColor: 'rgba(220,38,38,0.10)' }}
              >
                <Trash2 size={16} style={{ color: '#dc2626' }} />
              </span>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-bold" style={{ color: '#1C1C1C' }}>
                  Delete this session?
                </h3>
                <p className="text-xs mt-1" style={{ color: '#6b7280' }}>
                  Removes <span className="font-semibold">{confirmDelete.session_name}</span>{' '}
                  from {athlete.first_name || athlete.name || 'this athlete'}'s plan on{' '}
                  <span className="font-semibold">
                    {parseDate(confirmDelete.planned_date).toLocaleDateString('en-GB', {
                      weekday: 'short', day: 'numeric', month: 'short',
                    })}
                  </span>. The session template stays available to re-add later.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <button
                onClick={() => setConfirmDelete(null)}
                disabled={busy}
                className="px-3 py-1.5 text-xs font-semibold rounded transition-colors disabled:opacity-50"
                style={{ color: '#6b7280', border: '1px solid #e5e7eb', backgroundColor: '#fff' }}
              >
                Cancel
              </button>
              <button
                onClick={confirmDeleteRun}
                disabled={busy}
                className="px-3 py-1.5 text-xs font-semibold rounded transition-colors disabled:opacity-50"
                style={{ color: '#fff', backgroundColor: '#dc2626' }}
              >
                {busy ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast — bottom-right, auto-dismiss */}
      {toast && (
        <div
          className="absolute right-3 bottom-3 z-40 px-3 py-2 rounded-md shadow-lg text-[11px] font-semibold flex items-center gap-2 max-w-xs"
          style={{
            backgroundColor: toast.kind === 'error' ? '#fee2e2' : '#ecfeff',
            color:           toast.kind === 'error' ? '#991b1b' : '#155e75',
            border: `1px solid ${toast.kind === 'error' ? '#fecaca' : '#a5f3fc'}`,
          }}
        >
          <span className="flex-1">{toast.text}{toast.undo && <button onClick={() => undoPaste(toast.undo)} className="ml-3 underline font-bold">Undo</button>}</span>
          <button onClick={() => setToast(null)} className="opacity-60 hover:opacity-100">
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
}

// ─── DroppableDay ───────────────────────────────────────────────────
function DroppableDay({ dayISO, isEmpty, isToday, isLast, dragInProgress, children }) {
  const { isOver, setNodeRef } = useDroppable({
    id: `day-${dayISO}`,
    data: { dayISO },
  });
  return (
    <div
      ref={setNodeRef}
      className={`flex flex-col relative ${isEmpty ? 'group/emptyday' : ''}`}
      style={{
        borderRight: !isEmpty && !isLast ? '1px solid #f3f4f6' : 'none',
        backgroundColor: isOver
          ? 'rgba(165,141,105,0.12)'
          : isEmpty
            ? 'transparent'
            : isToday ? 'rgba(67,126,141,0.03)' : '#fff',
        outline: isOver ? '2px dashed #A58D69' : 'none',
        outlineOffset: -2,
        transition: 'background-color 120ms ease, outline 120ms ease',
        minHeight: dragInProgress ? 90 : undefined,
      }}
    >
      {children}
    </div>
  );
}

// ─── SelectableSessionCard ───────────────────────────────────────────
// Plain (no drag, no long-press) variant used when the week view is in
// selection mode. Tap toggles the checkbox; nothing else fires so the
// coach can't accidentally open the editor while picking multiple.
function SelectableSessionCard({ session, dim, checked, onToggle, registerRef }) {
  return (
    <div
      ref={registerRef}
      data-session-card
      onClick={onToggle}
      role="checkbox"
      aria-checked={checked}
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onToggle(); }}
      className="block w-full text-left rounded-lg transition-shadow cursor-pointer relative"
      style={{
        backgroundColor: checked ? 'rgba(165,141,105,0.08)' : '#fff',
        border: checked ? '2px solid #A58D69' : '1px solid #e5e7eb',
        opacity: dim ? 0.55 : 1,
      }}
    >
      <div className="absolute top-1.5 right-1.5">
        {checked
          ? <CheckSquare size={14} style={{ color: '#A58D69' }} fill="rgba(165,141,105,0.18)" />
          : <Square      size={14} style={{ color: '#9ca3af' }} />}
      </div>
      <div className="px-2.5 py-1.5 border-b border-gray-100">
        <div className="text-[11px] font-bold truncate pr-5" style={{ color: '#1C1C1C' }}>
          {session.session_name}
        </div>
      </div>
      <div className="px-2 py-1.5">
        <div className="text-[10px]" style={{ color: '#6b7280' }}>
          {session.items?.length || 0} item{(session.items?.length || 0) === 1 ? '' : 's'}
        </div>
      </div>
    </div>
  );
}

// ─── DraggableSessionCard ───────────────────────────────────────────
// Wraps SessionCard with dnd-kit drag wiring + a long-press timer that
// arms COPY mode. The card itself stays a plain presentational
// component so the click-to-open path is unchanged.
function DraggableSessionCard({
  session, dim, armed, isDraggingThis,
  onArmCopy, onClick, onRequestReplace, onClearOverride, onRequestDelete,
  attendance = null,
}) {
  const { attributes, listeners, setNodeRef, transform } = useDraggable({
    id: `planned-${session.id}`,
    data: { sessionId: session.id, plannedDate: session.planned_date },
  });

  // ── Long-press detector ─────────────────────────────────────────
  // Runs in PARALLEL with dnd-kit's own pointer listeners (events
  // bubble fine to both). Timer fires after COPY_HOLD_MS of a still
  // pointer; movement >8px before then cancels.
  const timerRef = useRef(null);
  const startRef = useRef(null);

  const startHoldTimer = useCallback((e) => {
    startRef.current = { x: e.clientX, y: e.clientY };
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      onArmCopy();
      timerRef.current = null;
    }, COPY_HOLD_MS);
  }, [onArmCopy]);

  const cancelHoldTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startRef.current = null;
  }, []);

  const trackHoldMove = useCallback((e) => {
    if (!startRef.current || !timerRef.current) return;
    const dx = e.clientX - startRef.current.x;
    const dy = e.clientY - startRef.current.y;
    if (Math.hypot(dx, dy) > 8) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const dragStyle = {
    // Don't apply the drag transform to the source card — the
    // DragOverlay handles all visual following. Source stays in place
    // and just fades while a drag is in flight, so the user always
    // has one preview (the overlay) and one origin marker (a faint
    // outline where the card came from). Previous version showed
    // BOTH the transform on the source AND the overlay — two cards
    // visible at once, confusing.
    visibility: isDraggingThis ? 'hidden' : 'visible',
    touchAction: 'none',
    // Block native text selection so the browser doesn't steal the
    // first 8px of pointer movement that dnd-kit needs to activate
    // a drag.
    userSelect:       'none',
    WebkitUserSelect: 'none',
    MozUserSelect:    'none',
    msUserSelect:     'none',
    cursor: 'grab',
  };

  // Nested-wrapper pattern. The OUTER div is owned by dnd-kit — its
  // {...listeners} stay untouched so the PointerSensor can attach
  // pointer capture + document-level move/up handlers cleanly. The
  // INNER div carries my hold-timer pointer handlers; events fire on
  // the inner div FIRST, then bubble up to dnd-kit. Previously I tried
  // composing both onto the same div, but JSX-spread semantics meant
  // a later onPointerDown attribute clobbered the one from listeners,
  // so dnd-kit never saw the pointer-down and drag never activated.
  return (
    <div
      ref={setNodeRef}
      style={dragStyle}
      {...attributes}
      {...listeners}
    >
      <div
        onPointerDown={startHoldTimer}
        onPointerMove={trackHoldMove}
        onPointerUp={cancelHoldTimer}
        onPointerCancel={cancelHoldTimer}
        onPointerLeave={cancelHoldTimer}
      >
        <SessionCard
          session={session}
          dim={dim}
          armed={armed}
          attendance={attendance}
          onClick={onClick}
          onRequestReplace={onRequestReplace}
          onClearOverride={onClearOverride}
          onRequestDelete={onRequestDelete}
        />
      </div>
    </div>
  );
}

// ─── SessionCard ────────────────────────────────────────────────────
function SessionCard({
  session, onClick, onRequestReplace, onClearOverride, onRequestDelete,
  dim = false, armed = false, attendance = null,
}) {
  return (
    <div
      onClick={onClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onClick(); }}
      className="block w-full text-left rounded-lg transition-shadow hover:shadow-sm cursor-pointer"
      style={{
        backgroundColor: '#fff',
        border: armed ? '2px solid #A58D69' : '1px solid #e5e7eb',
        boxShadow: armed ? '0 0 0 3px rgba(165,141,105,0.18)' : undefined,
        opacity: dim ? 0.55 : 1,
        transition: 'box-shadow 160ms ease, border-color 160ms ease',
      }}
    >
      <div className="px-2.5 py-1.5 border-b border-gray-100 flex items-center gap-1.5">
        <div className="flex-1 text-[11px] font-bold truncate" style={{ color: '#1C1C1C' }}>
          {session.session_name}
        </div>
        {attendance?.attendance && !dim && (
          <span
            className="shrink-0 inline-flex items-center gap-0.5 text-[8px] font-bold uppercase tracking-wider px-1 py-0.5 rounded"
            style={attendance.attendance === 'attending'
              ? { color: '#16a34a', backgroundColor: 'rgba(22,163,74,0.1)' }
              : { color: '#dc2626', backgroundColor: 'rgba(220,38,38,0.1)' }}
            title={attendance.attendance === 'attending'
              ? 'Athlete confirmed attending'
              : `Athlete can't make it${attendance.note ? `: ${attendance.note}` : ''}`}
          >
            {attendance.attendance === 'attending' ? 'Attending' : 'Can’t attend'}
          </span>
        )}
        {dim && (
          <span
            className="shrink-0 inline-flex items-center gap-0.5 text-[8px] font-bold uppercase tracking-wider px-1 py-0.5 rounded"
            style={{ color: '#16a34a', backgroundColor: 'rgba(22,163,74,0.1)' }}
          >
            ✓ Done
          </span>
        )}
        {/* Trash icon — hover-only on desktop (group/sesscard), always
            visible on touch. stopPropagation so it doesn't open the
            session editor, and pointerdown stops drag activation. */}
        <button
          onPointerDown={(e) => { e.stopPropagation(); }}
          onClick={(e) => {
            e.stopPropagation();
            onRequestDelete && onRequestDelete();
          }}
          className="shrink-0 p-1 rounded hover:bg-red-50 transition-colors"
          style={{ color: '#9ca3af' }}
          title="Delete this session"
          aria-label="Delete session"
        >
          <Trash2 size={11} />
        </button>
      </div>
      <div className="px-2 py-1.5 space-y-1">
        {session.items.length === 0 && (
          <div className="text-[10px] italic" style={{ color: '#9ca3af' }}>Empty session</div>
        )}
        {session.items.map((item, i) => (
          item.kind === 'note'
            ? <NoteItem key={i} content={item.content} />
            : <ExerciseItem
                key={i}
                {...item}
                onRequestReplace={() => onRequestReplace && onRequestReplace(item)}
                onClearOverride={() => onClearOverride && onClearOverride(item)}
              />
        ))}
      </div>
    </div>
  );
}

// ─── ExerciseItem ───────────────────────────────────────────────────
function ExerciseItem({
  letter,
  name,
  sets,
  reps,
  target_value,
  prescription_type,
  is_overridden,
  swapped_from,
  onRequestReplace,
  onClearOverride,
}) {
  const idx = letter ? letter.charCodeAt(0) - 'A'.charCodeAt(0) : 0;
  const tint = LETTER_TINTS[idx % LETTER_TINTS.length];
  const targetLabel = formatTarget(target_value, prescription_type);

  const setsRepsLine = sets != null && reps != null
    ? `${sets} × ${reps}${targetLabel ? ` · ${targetLabel}` : ''}`
    : null;

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  return (
    <div className="group/exrow flex items-start gap-2 relative">
      <span
        className="shrink-0 inline-flex items-center justify-center text-[9px] font-bold rounded mt-0.5"
        style={{
          width: 16, height: 16,
          backgroundColor: tint.bg,
          color: tint.fg,
        }}
      >
        {letter}
      </span>
      <div className="flex-1 min-w-0">
        <div
          className="text-[11px] font-semibold leading-snug"
          style={{
            color: '#1C1C1C',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
          title={swapped_from ? `${name} (swapped from ${swapped_from})` : name}
        >
          {name}
        </div>
        {setsRepsLine && (
          <div className="text-[10px] tabular-nums mt-0.5" style={{ color: '#6b7280' }}>
            {setsRepsLine}
          </div>
        )}
      </div>

      <div
        ref={menuRef}
        className="shrink-0 relative mt-0.5"
        style={{ width: 18, height: 18 }}
      >
        {is_overridden && (
          <span
            className="absolute inset-0 inline-flex items-center justify-center rounded-md transition-opacity pointer-events-none group-hover/exrow:opacity-0"
            style={{ backgroundColor: '#A58D69' }}
            title={swapped_from
              ? `Swapped from ${swapped_from} — click ⋮ to restore`
              : 'Swapped from this week'}
          >
            <ArrowLeftRight size={11} style={{ color: '#fff' }} strokeWidth={2.5} />
          </span>
        )}
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); setMenuOpen(o => !o); }}
          className={`absolute inset-0 flex items-center justify-center rounded hover:bg-gray-100 transition-opacity ${
            menuOpen
              ? 'opacity-100'
              : 'opacity-0 group-hover/exrow:opacity-100'
          }`}
          style={{ color: '#9ca3af' }}
          title="Exercise actions"
        >
          <MoreVertical size={12} />
        </button>
        {menuOpen && (
          <div
            className="absolute right-0 top-full mt-1 bg-white rounded-md shadow-lg py-1 z-30"
            style={{ border: '1px solid #e5e7eb', minWidth: 220 }}
            onClick={(e) => e.stopPropagation()}
          >
            {is_overridden && swapped_from && (
              <div
                className="px-3 py-1.5 text-[10px] italic border-b border-gray-100"
                style={{ color: '#9ca3af' }}
              >
                Swapped from {swapped_from}
              </div>
            )}
            <button
              onClick={(e) => { e.stopPropagation(); setMenuOpen(false); onRequestReplace && onRequestReplace(); }}
              className="w-full text-left px-3 py-1.5 text-[11px] font-medium hover:bg-gray-50 transition-colors"
              style={{ color: '#1C1C1C' }}
            >
              Replace from this week…
            </button>
            {is_overridden && (
              <button
                onClick={(e) => { e.stopPropagation(); setMenuOpen(false); onClearOverride && onClearOverride(); }}
                className="w-full text-left px-3 py-1.5 text-[11px] font-medium hover:bg-gray-50 transition-colors flex items-center gap-1.5"
                style={{ color: '#dc2626' }}
              >
                <RotateCcw size={11} />
                Restore original from this week
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── NoteItem ───────────────────────────────────────────────────────
function NoteItem({ content }) {
  return (
    <div className="flex items-start gap-2 pl-0.5">
      <span
        className="shrink-0 inline-flex items-center justify-center rounded mt-0.5"
        style={{ width: 16, height: 16, backgroundColor: 'rgba(165,141,105,0.12)' }}
      >
        <StickyNote size={9} style={{ color: '#A58D69' }} />
      </span>
      <div className="text-[10px] italic truncate" style={{ color: '#6b7280' }} title={content || 'Note'}>
        {content || 'Note'}
      </div>
    </div>
  );
}

// ─── helpers ────────────────────────────────────────────────────────
function addDaysISOAsDate(iso, days) {
  return parseDate(addDaysISO(iso, days));
}

function weekNumber(d) {
  const target = new Date(d.valueOf());
  const dayNr = (d.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  const firstThursday = target.valueOf();
  target.setMonth(0, 1);
  if (target.getDay() !== 4) target.setMonth(0, 1 + ((4 - target.getDay()) + 7) % 7);
  return 1 + Math.ceil((firstThursday - target) / 604800000);
}
