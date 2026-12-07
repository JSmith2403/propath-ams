import { useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useProgrammingSettings } from '../../hooks/useProgrammingSettings';
import { useCalendarEvents } from '../../hooks/useCalendarEvents';
import { useTrainingBlocks } from '../../hooks/useTrainingBlocks';
import { usePlannedSessions, plannedSessionsAsEvents } from '../../hooks/usePlannedSessions';
import { useAttendanceForRange } from '../../hooks/useSessionAttendance';
import {
  movePlannedSession, copyPlannedSession, deletePlannedSession,
  pastePlannedSessions, undoPastedSessions, listPlannedInRange, deletePlannedSessions, copyToBoard,
} from '../../hooks/usePlannedSessionMutations';
import { useWeekBoard, setWeekBoard } from '../../hooks/useWeekBoard';
import { buildWeekClipboard, buildSessionClipboard, clipboardLabel, planPaste, planPasteOnDay, pasteSpan } from '../../utils/weekClipboard';
import EventModal from './EventModal';
import WeekTextImportModal from './WeekTextImportModal';
import BlockList        from './blocks/BlockList';
import BlockModal       from './blocks/BlockModal';
import BlockTimelineBar from './blocks/BlockTimelineBar';
import ConfirmDialog    from './blocks/ConfirmDialog';
import ProgrammeCalendar, {
  _addDays   as addDays,
  _dayDiff   as dayDiff,
  _parseDate as parseDate,
  _toISO     as toISO,
  _formatToastDate as formatToastDate,
} from './ProgrammeCalendar';
import AthleteWeekViewV2 from './AthleteWeekViewV2';
import AthleteViewModal from './AthleteViewModal';
import DayQuickAddMenu from './DayQuickAddMenu';
import BlockBuilderModal from './programme/builder/BlockBuilderModal';
import { buildBlockColourMap } from '../../utils/blockColours';
import { mondayOfISO, addDaysISO } from '../../utils/blockHelpers';
import {
  loadAthleteBlock,
  saveAthleteBlock,
  saveBlockTemplate,
} from '../../utils/programmeTemplates';

// Reserved name for the lightweight, auto-created 1-week blocks behind
// "Plan for a week" / "Plan for 1 Session" — never shown to the coach
// as a naming decision, and matches the reserved name in
// usePlannedSessionMutations.js's own FreeForm cleanup logic.
const FREEFORM_NAME = 'FreeForm';

// Combine a fallback message with the supabase error so the user gets
// real diagnostic info inline in the modal.
function formatError(err, fallback) {
  if (!err) return fallback;
  const detail = err.message || (typeof err === 'string' ? err : '');
  return detail ? `${fallback} ${detail}` : fallback;
}

/**
 * ProgrammeView (Surface 1) — Programme sub-tab inside the athlete profile.
 *
 * Scope: shows ONLY the current athlete's events. No multi-athlete sidebar.
 * The cross-athlete master calendar lives in a separate top-level "Programme"
 * page (Surface 2 — built next).
 *
 * Includes:
 *   • programming_active toggle for the current athlete (B1)
 *   • Month / Week calendar with multi-day pills (B2 + B4)
 *   • Add / Edit / Delete event flow via modal (B5 / B6)
 *   • Empty-state hint (B7)
 */
export default function ProgrammeView({
  athlete,
  role = 'admin',
  // Optional one-shot deep-link from Overview → Calendar (gym session click).
  // Shape: { viewMode, viewDate, nonce } | null. Re-applied whenever `nonce`
  // changes so successive clicks on the same session still re-focus.
  initialFocus = null,
}) {
  const canEdit = role === 'admin' || role === 'co_admin';

  // ── Toggle state ────────────────────────────────────────────────────────
  const { isActive, loading: settingsLoading, setActive } = useProgrammingSettings(athlete.id);

  // ── Events state (only fetched while active) ────────────────────────────
  const athleteIds = useMemo(() => (isActive ? [athlete.id] : []), [isActive, athlete.id]);
  const {
    events,
    loading: eventsLoading,
    addEvent,
    updateEvent,
    updateEventOptimistic,
    deleteEventOptimistic,
  } = useCalendarEvents(athleteIds, { includeTeamEvents: true });

  // Training blocks for this athlete (Surface 1 only fetches its own
  // athlete's blocks). Same dependency on `isActive` as events so the
  // hook idles while programming is off.
  const {
    blocks,
    loading: blocksLoading,
    addBlock,
    updateBlockOptimistic,
    deleteBlockOptimistic,
    addWeekToBlock,
    removeLastWeekFromBlock,
  } = useTrainingBlocks(athleteIds);

  // FreeForm blocks hold one-off / single-week sessions. They're plumbing, not something the coach
  // planned as a block, so they stay out of the timeline bar and the Manage Blocks list — their
  // sessions still show on the calendar as normal pills.
  const realBlocks = useMemo(() => blocks.filter(b => b.block_name !== FREEFORM_NAME), [blocks]);

  // Planned training sessions (block-based, including lightweight
  // FreeForm blocks) — fed into the calendar as pills via
  // plannedSessionsAsEvents. `refreshPlanned` is invoked after any
  // mutation that resizes/relocates/adds sessions so the calendar
  // pills don't lag behind the schema.
  const { planned: plannedRows, refresh: refreshPlanned } = usePlannedSessions(athleteIds);
  const attendanceById = useAttendanceForRange(athleteIds);
  const plannedEvents = useMemo(() => plannedSessionsAsEvents(plannedRows).map(p => {
    const a = attendanceById[p._planned_id];
    return a ? { ...p, _attendance: a.attendance, _attendanceNote: a.note } : p;
  }), [plannedRows, attendanceById]);

  // ── Calendar view state ──────────────────────────────────────────────────
  const [viewMode, setViewMode] = useState(initialFocus?.viewMode || 'month');
  const [viewDate, setViewDate] = useState(() => initialFocus?.viewDate ? new Date(initialFocus.viewDate) : new Date());
  // Re-apply the deep-link every time nonce changes (repeat clicks on the
  // same date from Overview should still jump the calendar back to it).
  const lastFocusNonce = useRef(initialFocus?.nonce);
  if (initialFocus?.nonce !== undefined && initialFocus.nonce !== lastFocusNonce.current) {
    lastFocusNonce.current = initialFocus.nonce;
    if (initialFocus.viewMode) setViewMode(initialFocus.viewMode);
    if (initialFocus.viewDate) setViewDate(new Date(initialFocus.viewDate));
  }

  // Bumped after anything that rewrites the programme (builder save) so
  // the Week view — which owns its own fetch — reloads too.
  const [programmeVersion, setProgrammeVersion] = useState(0);

  // ── Delete a single planned session from month view ──────────────────────
  const [confirmDeleteSession, setConfirmDeleteSession] = useState(null); // event | null
  const handleConfirmDeleteSession = async () => {
    const target = confirmDeleteSession;
    setConfirmDeleteSession(null);
    if (!target) return;
    const res = await deletePlannedSession(target._planned_id);
    if (!res.ok) {
      showToast(`Couldn't delete. ${res.error?.message || ''}`.trim(), 'error');
      return;
    }
    refreshPlanned();
    showToast(`Deleted '${target.event_name}'`);
  };

  // ── Week board: copy a run of weeks, paste them anywhere ─────────────────
  const board = useWeekBoard();
  const [pasteConfirm, setPasteConfirm] = useState(null);   // { mondayISO, span, existing } while asking add / replace
  const [lastPaste, setLastPaste]       = useState(null);   // { created, copied, span, canUndo } for the Undo strip
  const [pasting, setPasting]           = useState(false);

  const spanLabel = (span) => `${formatToastDate(span.startISO)} – ${formatToastDate(span.endISO)}`;

  const handleCopyWeeks = (aISO, bISO) => {
    const clip = buildWeekClipboard(plannedEvents, aISO, bISO, { athleteId: athlete.id, athleteName: athlete.name });
    if (!clip.items.length) { showToast('No planned sessions in those weeks.', 'error'); return; }
    copyToBoard(clip);
    setLastPaste(null);
    showToast(`Copied ${clip.weeks} week${clip.weeks === 1 ? '' : 's'} (${clip.items.length} sessions) to the board`);
  };

  const runPasteWeeks = async (mondayISO, mode) => {
    if (!board || pasting) return;
    setPasteConfirm(null);
    setPasting(true);
    const span = pasteSpan(board, mondayISO);
    // Replace: note what is there now, paste, and only then remove the old ones, so a failed paste loses nothing.
    let old = [];
    if (mode === 'replace') {
      const found = await listPlannedInRange(athlete.id, span.startISO, span.endISO);
      if (!found.ok) {
        setPasting(false);
        showToast(`Couldn't read those weeks. ${found.error?.message || ''}`.trim(), 'error');
        return;
      }
      old = found.ids;
    }
    const res = await pastePlannedSessions({ pairs: planPaste(board, mondayISO), targetAthleteId: athlete.id, snapshot: board.snapshot });
    if (!res.ok) {
      await undoPastedSessions(res.created);   // don't leave half a paste behind
      setPasting(false);
      refreshPlanned();
      showToast(`Couldn't paste. ${res.error?.message || ''}`.trim(), 'error');
      return;
    }
    const cleared = old.length ? await deletePlannedSessions(old) : { ok: true };
    setPasting(false);
    refreshPlanned();
    setProgrammeVersion(v => v + 1);
    if (!cleared.ok) showToast(`Pasted, but couldn't remove some of the old sessions. ${cleared.error?.message || ''}`.trim(), 'error');
    setLastPaste({ created: res.created, copied: res.copied, span, canUndo: mode !== 'replace', replaced: mode === 'replace' });
  };

  const handlePasteWeeks = (mondayISO) => {
    if (!board) return;
    const span = pasteSpan(board, mondayISO);
    const existing = plannedEvents.filter(e => e.start_date >= span.startISO && e.start_date <= span.endISO).length;
    if (existing > 0) setPasteConfirm({ mondayISO, span, existing });
    else runPasteWeeks(mondayISO, 'add');
  };

  // Single session copied from its pill, or a paste dropped on one day of the month view.
  const handleCopySession = (event) => {
    copyToBoard(buildSessionClipboard(
      [{ plannedId: event._planned_id, dateISO: event.start_date, name: event.event_name }],
      { athleteId: athlete.id, athleteName: athlete.name },
    ));
    setLastPaste(null);
  };

  const handlePaste = async (targetISO) => {
    if (!board || pasting) return;
    setPasting(true);
    const pairs = planPasteOnDay(board, targetISO);
    const res = await pastePlannedSessions({ pairs, targetAthleteId: athlete.id, snapshot: board.snapshot });
    if (!res.ok) await undoPastedSessions(res.created);
    setPasting(false);
    refreshPlanned();
    setProgrammeVersion(v => v + 1);
    if (!res.ok) { showToast(`Couldn't paste. ${res.error?.message || ''}`.trim(), 'error'); return; }
    const dates = pairs.map(x => x.targetDateISO).sort();
    setLastPaste({ created: res.created, copied: res.copied, span: { startISO: dates[0], endISO: dates[dates.length - 1] }, canUndo: true });
  };

  const handleUndoPaste = async () => {
    const last = lastPaste;
    if (!last) return;
    setLastPaste(null);
    const res = await undoPastedSessions(last.created);
    refreshPlanned();
    setProgrammeVersion(v => v + 1);
    showToast(res.ok ? 'Paste undone' : `Couldn't undo. ${res.error?.message || ''}`.trim(), res.ok ? 'success' : 'error');
  };

  // Status strip under the calendar toolbar: what's on the board, or what the last paste did.
  const boardSlot = (board || lastPaste || pasting) ? (
    <div className="flex items-center gap-3 px-4 py-2 border-b text-xs" style={{ backgroundColor: '#eef5f7', borderColor: '#d3e4e9' }}>
      {pasting ? (
        <span className="font-semibold" style={{ color: '#2f5f6c' }}>Pasting…</span>
      ) : lastPaste ? (
        <>
          <span className="font-semibold" style={{ color: '#2f5f6c' }}>
            Pasted {lastPaste.copied} session{lastPaste.copied === 1 ? '' : 's'} on {spanLabel(lastPaste.span)}
          </span>
          <div className="flex-1" />
          {lastPaste.canUndo && (
            <button onClick={handleUndoPaste} className="font-semibold underline" style={{ color: '#2f5f6c' }}>Undo</button>
          )}
          <button onClick={() => setLastPaste(null)} className="text-gray-500 hover:text-gray-800" aria-label="Dismiss">✕</button>
        </>
      ) : (
        <>
          <span className="font-semibold" style={{ color: '#2f5f6c' }}>
            Copied: {clipboardLabel(board)}
            {board.sourceAthleteName ? ` · from ${board.sourceAthleteName}` : ''}
          </span>
          <span className="text-gray-500 hidden md:inline">Move to any month, then tap the clipboard beside a week, or choose Paste on a day</span>
          <div className="flex-1" />
          <button onClick={() => setWeekBoard(null)} className="font-semibold text-gray-500 hover:text-gray-800">Clear</button>
        </>
      )}
    </div>
  ) : null;

  // ── Modal state ─────────────────────────────────────────────────────────
  // event === null means a fresh add. event === { start_date, ... } may carry
  // a default start_date when adding via the cell hover affordance.
  const [modal, setModal] = useState(null);

  const openAdd       = () => { if (!canEdit) return; setEventSaveError(null); setModal({ mode: 'add',  event: null }); };
  const openEdit      = (event) => {
    setEventSaveError(null);
    // Planned session pill (block-based or a lightweight FreeForm
    // block) — open the session builder instead of the event editor.
    if (event?.is_planned) {
      const target = blocks.find(b => b.id === event._block_id);
      if (target) openBlockBuilder(target);
      return;
    }
    // Brief 5a — team events on a per-athlete calendar are always
    // read-only here. Edits happen on the Shared Calendar surface.
    if (event?.is_team_event) {
      setModal({ mode: 'edit', event, readOnly: true });
      return;
    }
    if (!canEdit) return;
    setModal({ mode: 'edit', event });
  };
  const close         = () => { setModal(null); setEventSaveError(null); };

  const handleMoveEvent = async (event, newStartISO) => {
    if (!canEdit || event.is_team_event) return;
    // Planned-session pills are dragged around the block-based
    // planned_sessions table, not calendar_events — separate mutation,
    // separate (re)fetch.
    if (event.is_planned) {
      const res = await movePlannedSession(event._planned_id, newStartISO);
      if (res.ok) {
        refreshPlanned();
        showToast(`Moved '${event.event_name}' to ${formatToastDate(newStartISO)}`);
      } else {
        showToast(`Couldn't reschedule. ${res.error?.message || ''}`.trim(), 'error');
      }
      return;
    }
    const oldStart  = parseDate(event.start_date);
    const oldEnd    = event.end_date ? parseDate(event.end_date) : null;
    const newStart  = parseDate(newStartISO);
    const duration  = oldEnd ? dayDiff(oldEnd, oldStart) : 0;
    const newEndISO = oldEnd ? toISO(addDays(newStart, duration)) : null;
    const res = await updateEventOptimistic(event.id, { start_date: newStartISO, end_date: newEndISO });
    if (!res.ok) showToast(`Couldn't reschedule. ${res.error?.message || ''}`.trim(), 'error');
  };

  // Hold-then-drag a planned-session pill — copies it onto the target day
  // instead of moving it (mirrors the week grid's long-press gesture).
  const handleCopyMove = async (event, newDateISO) => {
    if (!canEdit) return;
    const res = await copyPlannedSession(event._planned_id, newDateISO);
    if (res.ok) {
      refreshPlanned();
      showToast(`Copied '${event.event_name}' to ${formatToastDate(newDateISO)}`);
    } else {
      showToast(`Couldn't copy. ${res.error?.message || ''}`.trim(), 'error');
    }
  };

  // ── Block modal state ────────────────────────────────────────────────────
  const [blockModal,     setBlockModal]     = useState(null); // { mode, block }
  const [blockSaveError, setBlockSaveError] = useState(null);
  const [eventSaveError, setEventSaveError] = useState(null);
  const openBlockAdd  = (presetStartDate) => { if (!canEdit) return; setBlockSaveError(null); setBlockModal({ mode: 'add', block: presetStartDate ? { start_date: presetStartDate } : null }); };
  const openBlockEdit = (block) => { if (!canEdit) return; setBlockSaveError(null); setBlockModal({ mode: 'edit', block }); };
  const closeBlock    = () => { setBlockModal(null); setBlockSaveError(null); };

  // ── Athlete block builder state (Brief 5a) ──────────────────────────────
  // builderState = null | { loading: true, blockId, focusSessionTempId? }
  //              | { draft, blockId, focusSessionTempId? }
  const [builderState,   setBuilderState]   = useState(null);
  const [builderError,   setBuilderError]   = useState(null);
  const [confirmDelete,  setConfirmDelete]  = useState(null); // block from builder

  const openBlockBuilder = async (block, opts = {}) => {
    if (!block?.id) {
      console.error('[ProgrammeView] openBlockBuilder called without a block id', block);
      showToast("Couldn't open the builder — no block id.", 'error');
      return;
    }
    setBuilderError(null);
    setBuilderState({ loading: true, blockId: block.id, focusSessionTempId: opts.focusSessionTempId });
    const res = await loadAthleteBlock(block.id);
    if (res.ok) {
      setBuilderState({ loading: false, blockId: block.id, draft: res.draft, focusSessionTempId: opts.focusSessionTempId });
    } else {
      setBuilderState(null);
      showToast(`Couldn't open block. ${res.error?.message || ''}`.trim(), 'error');
    }
  };
  // Closing the builder (Cancel / X / backdrop). A FreeForm block is created the moment "Plan for 1
  // Session" is tapped, so if the coach backs out without adding anything, remove the empty block
  // rather than leaving a stray one behind. Only ever touches an empty block named FreeForm.
  const closeBuilder = async () => {
    const id = builderState?.blockId;
    setBuilderState(null);
    const block = id ? blocks.find(b => b.id === id) : null;
    if (!block || block.block_name !== FREEFORM_NAME) return;
    const [planned, templates] = await Promise.all([
      supabase.from('planned_sessions').select('id', { count: 'exact', head: true }).eq('block_id', id),
      supabase.from('block_sessions').select('id', { count: 'exact', head: true }).eq('block_id', id),
    ]);
    if (planned.error || templates.error) return;            // can't tell — leave it alone
    if (planned.count === 0 && templates.count === 0) await deleteBlockOptimistic(id);
  };

  // AthleteWeekViewV2 hands back a planned_sessions row (from
  // usePlannedWeekDetail) rather than the calendar-pill event shape —
  // it already carries block_id directly, so no _block_id lookup dance
  // is needed like openEdit's is_planned branch does.
  const handleClickPlannedFromWeekView = (session) => {
    const target = blocks.find(b => b.id === session.block_id);
    if (target) openBlockBuilder(target);
  };

  // "Plan for 1 Session" / "Plan for a week" — no naming form, no
  // "block" language anywhere: silently create a lightweight 1-week
  // FreeForm block and drop straight into the same exercise builder
  // used for real blocks, where "Add Session" covers both cases
  // (one session, or several across the week).
  const createFreeFormAndOpen = async (dateISO, { weekMode = false } = {}) => {
    if (!canEdit) return;
    const startDate = weekMode ? mondayOfISO(dateISO) : dateISO;
    const existing = blocks.find(b => b.block_name === FREEFORM_NAME && b.start_date <= dateISO && dateISO <= b.end_date);
    if (existing) { await openBlockBuilder(existing); return; }
    const res = await addBlock({
      athlete_id: athlete.id,
      block_name: FREEFORM_NAME,
      start_date: startDate,
      end_date: addDaysISO(startDate, 6),
      duration_weeks: 1,
      target_event_id: null,
      notes: null,
    });
    if (!res?.ok) {
      showToast(`Couldn't start. ${res?.error?.message || ''}`.trim(), 'error');
      return;
    }
    await openBlockBuilder(res.row);
  };

  const handleBuilderSave = async (draft) => {
    if (!builderState?.blockId) return { ok: false, error: new Error('Missing block id') };
    const res = await saveAthleteBlock(builderState.blockId, draft);
    if (res.ok) {
      // saveAthleteBlock rewrites block_sessions/planned_sessions, so both
      // the month pills and the week grid must refetch — otherwise an
      // imported/edited session only appears after a full page reload.
      refreshPlanned();
      setProgrammeVersion(v => v + 1);
      showToast('Block saved');
    }
    return res;
  };

  const handleSaveAsTemplate = async (draft) => {
    const name = window.prompt('Save as new template — name?', draft.block.name || '');
    if (!name || !name.trim()) return { ok: false, error: new Error('Cancelled') };
    const res = await saveBlockTemplate({ ...draft, block: { ...draft.block, name: name.trim() } });
    if (res.ok) showToast('Saved as template');
    else        showToast(`Couldn't save template. ${res.error?.message || ''}`.trim(), 'error');
    return res;
  };

  const handleBuilderEditDetails = () => {
    if (!builderState?.blockId) return;
    const block = blocks.find(b => b.id === builderState.blockId);
    if (block) openBlockEdit(block);
  };

  const handleBuilderDeleteRequest = () => {
    if (!builderState?.blockId) return;
    const block = blocks.find(b => b.id === builderState.blockId);
    if (block) setConfirmDelete(block);
  };

  const handleBuilderDeleteConfirm = async () => {
    const target = confirmDelete;
    setConfirmDelete(null);
    if (!target) return;
    const res = await deleteBlockOptimistic(target.id);
    if (res.ok) {
      closeBuilder();
      refreshPlanned();
      showToast('Block deleted');
    } else {
      showToast(`Couldn't delete block. ${res.error?.message || ''}`.trim(), 'error');
    }
  };

  // Pending week-removal confirmation
  const [removeWeekTarget, setRemoveWeekTarget] = useState(null);

  const handleAddWeek = async (block) => {
    const res = await addWeekToBlock(block.id);
    if (!res.ok) {
      showToast(`Couldn't add week. ${res.error?.message || ''}`.trim(), 'error');
      return;
    }
    // The shift cascade in useTrainingBlocks moves later blocks' planned
    // sessions on the DB side — refetch so the calendar reflects it.
    refreshPlanned();
  };

  const handleConfirmRemoveWeek = async () => {
    const target = removeWeekTarget;
    setRemoveWeekTarget(null);
    if (!target) return;
    const res = await removeLastWeekFromBlock(target.id);
    if (!res.ok) {
      showToast(`Couldn't remove week. ${res.error?.message || ''}`.trim(), 'error');
      return;
    }
    // Dropped-week planned_sessions have been deleted server-side; later
    // blocks shifted. Refetch so the calendar pills disappear immediately.
    refreshPlanned();
  };

  // Block colour map — shared between the timeline bar and the calendar
  // bottom-marker so colours always agree.
  const blockColourMap = useMemo(() => buildBlockColourMap(blocks), [blocks]);

  // ── Toast state (shown after a successful drag-and-drop reschedule) ─────
  const [toast, setToast] = useState(null); // { msg, kind }
  const [weekImport, setWeekImport] = useState(false); // "Add training from text" open
  const [athleteView, setAthleteView] = useState(false); // view-only look at the athlete's training screen
  const toastTimer = useRef(null);
  const showToast = (msg, kind = 'success') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ msg, kind });
    toastTimer.current = setTimeout(() => setToast(null), 2200);
  };

  // ── Drag reschedule handler — optimistic, preserves duration ────────────
  // The pill repositions instantly; the network update fires silently.
  // On failure we revert and show an error toast.
  // ── Block save / delete ─────────────────────────────────────────────────
  const handleBlockSave = async (payload) => {
    setBlockSaveError(null);
    if (blockModal?.mode === 'edit' && blockModal.block?.id) {
      const id = blockModal.block.id;
      const res = await updateBlockOptimistic(id, payload);
      if (res.ok) closeBlock();
      else setBlockSaveError(formatError(res.error, "Couldn't save block."));
    } else {
      const res = await addBlock(payload);
      if (res?.ok) { closeBlock(); await openBlockBuilder(res.row); }
      else setBlockSaveError(formatError(res?.error, "Couldn't add block."));
    }
  };

  const handleBlockDelete = async (block) => {
    setBlockSaveError(null);
    const res = await deleteBlockOptimistic(block.id);
    if (res.ok) { closeBlock(); refreshPlanned(); }
    else setBlockSaveError(formatError(res.error, "Couldn't delete block."));
  };

  // Build target-event options for the block modal. Per Brief 3 #5:
  // - new block: competitions only, on/after the proposed start
  // - edit mode: all competitions for this athlete (past included)
  const blockModalEventOptions = useMemo(() => {
    if (!blockModal) return [];
    const competitions = events.filter(e => e.event_type === 'competition');
    if (blockModal.mode === 'edit') return competitions;
    const startCutoff = blockModal.block?.start_date;
    if (!startCutoff) return competitions;
    return competitions.filter(e => e.start_date >= startCutoff);
  }, [blockModal, events]);

  const handleSave = async (payload) => {
    setEventSaveError(null);
    if (modal?.mode === 'edit' && modal.event?.id) {
      // Optimistic edit — apply locally, fire network. Modal stays open
      // until we know the result; on success it closes, on failure the
      // local state reverts and an inline error appears.
      const id = modal.event.id;
      const res = await updateEventOptimistic(id, payload);
      if (res.ok) close();
      else setEventSaveError(formatError(res.error, "Couldn't save changes."));
    } else {
      // New event — pessimistic (needs DB-assigned id).
      const res = await addEvent(payload);
      if (res?.ok) close();
      else setEventSaveError(formatError(res?.error, "Couldn't add event."));
    }
  };

  const handleDelete = async (id) => {
    setEventSaveError(null);
    const res = await deleteEventOptimistic(id);
    if (res.ok) close();
    else setEventSaveError(formatError(res.error, "Couldn't delete event."));
  };

  // ── Activation toggle card ──────────────────────────────────────────────
  // Brief Part 3: programming is always-on. The toggle UI has been
  // removed from the rendered tree below; the variable is retained as
  // dead code in case the toggle is ever re-introduced.
  const ToggleCard = null;

  // ── Inactive state ──────────────────────────────────────────────────────
  // Dead branch under the always-on contract — useProgrammingSettings now
  // hard-returns isActive: true. Left in place so a future revert is a
  // one-line hook change rather than a re-add.
  if (!settingsLoading && !isActive) {
    return (
      <div className="space-y-6">
        <div
          className="rounded-xl p-12 text-center"
          style={{ backgroundColor: '#fff', border: '1px solid #e5e7eb' }}
        >
          <p className="text-sm" style={{ color: '#6b7280' }}>
            Programming is not active for this athlete.
          </p>
        </div>
      </div>
    );
  }

  // ── Loading state ───────────────────────────────────────────────────────
  if (settingsLoading) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-center py-20">
          <div
            className="w-8 h-8 border-2 rounded-full animate-spin"
            style={{ borderColor: '#e5e7eb', borderTopColor: '#A58D69' }}
          />
        </div>
      </div>
    );
  }

  // ── Active state — calendar only (no sidebar on Surface 1) ──────────────
  return (
    <div className="space-y-6">
      {/* Block timeline above the calendar.
          Click block → session builder for that athlete's snapshot.
          Pencil hover-icon on block → block-details modal (name/dates). */}
      <div className="flex justify-end gap-2 -mb-3">
        <button onClick={() => setAthleteView(true)}
          className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-gray-300 text-gray-700 bg-white hover:bg-gray-50">
          Athlete view
        </button>
        {canEdit && (
          <button onClick={() => setWeekImport(true)}
            className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-gray-300 text-gray-700 bg-white hover:bg-gray-50">
            Add training from text
          </button>
        )}
      </div>
      <BlockTimelineBar
        blocks={realBlocks}
        canEdit={canEdit}
        onAdd={() => openBlockAdd()}
        onClickBlock={openBlockBuilder}
        onEditBlockDetails={openBlockEdit}
        onAddWeek={handleAddWeek}
        onRemoveLastWeek={(block) => setRemoveWeekTarget(block)}
        onBlankWeekClick={(weekStartISO) => createFreeFormAndOpen(weekStartISO, { weekMode: true })}
        showHeading
      />

      {/* Month view: block-based and FreeForm sessions plus
          competitions/camps/testing days, all on one grid. Hovering a
          blank day surfaces the quick-add menu (session / week / block);
          hovering an existing session pill surfaces a copy icon so it
          can be pasted onto another day via that same menu.

          Week view swaps to the full session-breakdown week grid
          (exercises, sets/reps, notes inline per day) with its own
          drag-to-move/copy, bulk actions and add-session popover —
          calendar events (competitions/camps/testing) don't overlay
          here, only in month view. */}
      {viewMode === 'week' ? (
        <AthleteWeekViewV2
          athlete={athlete}
          viewDate={viewDate}
          onChangeDate={setViewDate}
          onChangeView={setViewMode}
          onClickPlanned={handleClickPlannedFromWeekView}
          onChanged={refreshPlanned}
          externalRefreshKey={programmeVersion}
        />
      ) : (
        <ProgrammeCalendar
          viewMode={viewMode}
          onChangeView={setViewMode}
          viewDate={viewDate}
          onChangeDate={setViewDate}
          canEdit={canEdit}
          onAddEvent={openAdd}
          onMoveEvent={handleMoveEvent}
          onCopyMove={handleCopyMove}
          events={[...events, ...plannedEvents]}
          onClickEvent={openEdit}
          pillColourMode="priority"
          athleteContext
          blocks={blocks}
          blockColourMap={blockColourMap}
          renderDayHover={canEdit ? (iso, helpers) => (
            <>
            {board && (
              <button onClick={() => handlePaste(iso)} disabled={pasting}
                className="absolute bottom-1 left-1 right-1 z-10 rounded text-[10px] font-bold py-1 text-white disabled:opacity-60"
                style={{ backgroundColor: '#437E8D' }}>
                {pasting ? 'Pasting…' : 'Paste here'}
              </button>
            )}
            <DayQuickAddMenu
              dateISO={iso}
              clipboard={board ? { name: board.items.length === 1 ? board.items[0].name : clipboardLabel(board) } : null}
              onPlanSession={(d) => createFreeFormAndOpen(d)}
              onPlanWeek={(d) => createFreeFormAndOpen(d, { weekMode: true })}
              onPlanBlock={(d) => openBlockAdd(d)}
              onPaste={handlePaste}
              keepAlive={helpers.keepAlive}
              release={helpers.release}
            />
            </>
          ) : null}
          onCopyPlanned={canEdit ? handleCopySession : null}
          onDeletePlanned={canEdit ? (event) => setConfirmDeleteSession(event) : null}
          weekTools={canEdit ? { board, slot: boardSlot, onCopyWeeks: handleCopyWeeks, onPasteWeeks: handlePasteWeeks } : null}
        />
      )}

      {/* Manage Blocks — collapsible secondary list */}
      <BlockList
        blocks={realBlocks}
        events={events}
        loading={blocksLoading}
        canEdit={canEdit}
        onAdd={() => openBlockAdd()}
        onEdit={openBlockEdit}
        onDelete={handleBlockDelete}
        onClickLinkedEvent={openEdit}
      />

      {athleteView && <AthleteViewModal athlete={athlete} onClose={() => setAthleteView(false)} />}

      {weekImport && (
        <WeekTextImportModal
          athlete={athlete}
          defaultDateISO={viewDate.toLocaleDateString('en-CA')}
          onClose={() => setWeekImport(false)}
          onDone={() => { refreshPlanned(); setProgrammeVersion(v => v + 1); }}
        />
      )}

      {modal && (
        <EventModal
          mode={modal.mode}
          initialEvent={modal.event}
          defaultAthleteId={athlete.id}
          athleteOptions={[{ id: athlete.id, name: athlete.name }]}
          onSave={handleSave}
          onDelete={modal.mode === 'edit' && !modal.readOnly ? handleDelete : null}
          onClose={close}
          saveError={eventSaveError}
          readOnly={!!modal.readOnly}
          allowTeamEvents={false}
        />
      )}

      {blockModal && (
        <BlockModal
          mode={blockModal.mode}
          initialBlock={blockModal.block}
          athleteId={athlete.id}
          athleteName={athlete.name}
          existingBlocks={blocks}
          targetEventOptions={blockModalEventOptions}
          onSave={handleBlockSave}
          onDelete={blockModal.mode === 'edit' ? () => handleBlockDelete(blockModal.block) : null}
          onClose={closeBlock}
          saveError={blockSaveError}
        />
      )}

      {builderState?.draft && (
        <BlockBuilderModal
          initialDraft={builderState.draft}
          parentLocked
          athleteMode
          contextSubtitle={athlete.name}
          focusSessionTempId={builderState.focusSessionTempId}
          onSave={handleBuilderSave}
          onClose={closeBuilder}
          onEditDetails={canEdit ? handleBuilderEditDetails : null}
          onSaveAsTemplate={canEdit ? handleSaveAsTemplate : null}
          onDeleteBlock={canEdit ? handleBuilderDeleteRequest : null}
        />
      )}
      {builderState?.loading && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center"
          style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
        >
          <div className="bg-white rounded-lg px-5 py-3 text-xs" style={{ color: '#6b7280' }}>
            Loading block…
          </div>
        </div>
      )}
      {builderError && (
        <div className="fixed bottom-6 right-6 px-4 py-2.5 rounded-lg text-xs font-semibold text-white shadow-lg z-[90]" style={{ backgroundColor: '#dc2626' }}>
          {builderError}
        </div>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title="Delete block?"
          body={`"${confirmDelete.block_name}" and all of its sessions will be permanently removed for ${athlete.name}.`}
          confirmLabel="Delete"
          danger
          onConfirm={handleBuilderDeleteConfirm}
          onCancel={() => setConfirmDelete(null)}
        />
      )}

      {confirmDeleteSession && (
        <ConfirmDialog
          title="Delete this session?"
          body={`Removes "${confirmDeleteSession.event_name}" from ${athlete.name}'s plan on ${parseDate(confirmDeleteSession.start_date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}. The session template stays available to re-add later.`}
          confirmLabel="Delete"
          danger
          onConfirm={handleConfirmDeleteSession}
          onCancel={() => setConfirmDeleteSession(null)}
        />
      )}

      {pasteConfirm && (
        <ConfirmDialog
          title="Those weeks already have sessions"
          body={
            <>
              {spanLabel(pasteConfirm.span)} already has {pasteConfirm.existing} session{pasteConfirm.existing === 1 ? '' : 's'} for {athlete.name}.
              {'\n\n'}<strong>Add alongside</strong> keeps them and puts the pasted sessions in as well.
              {'\n'}<strong>Replace</strong> clears the planned sessions first (completed and missed ones stay). It can't be undone.
              {'\n\n'}
              <button
                onClick={() => runPasteWeeks(pasteConfirm.mondayISO, 'replace')}
                className="px-3 py-1.5 text-xs font-semibold text-white rounded"
                style={{ backgroundColor: '#dc2626' }}
              >
                Replace them
              </button>
            </>
          }
          confirmLabel="Add alongside"
          onConfirm={() => runPasteWeeks(pasteConfirm.mondayISO, 'add')}
          onCancel={() => setPasteConfirm(null)}
        />
      )}

      {removeWeekTarget && (
        <ConfirmDialog
          title="Remove last week"
          body={
            <>
              Remove the last week of <strong>{removeWeekTarget.block_name}</strong>?
              {'\n\n'}This shortens the block from {removeWeekTarget.duration_weeks} weeks to {removeWeekTarget.duration_weeks - 1} weeks.
              Subsequent blocks shift 7 days earlier.
            </>
          }
          confirmLabel="Remove week"
          danger
          onConfirm={handleConfirmRemoveWeek}
          onCancel={() => setRemoveWeekTarget(null)}
        />
      )}

      {/* Toast — bottom-right of the viewport */}
      {toast && (
        <div
          className="fixed bottom-6 right-6 px-4 py-2.5 rounded-lg text-xs font-semibold text-white shadow-lg z-[90]"
          style={{ backgroundColor: toast.kind === 'error' ? '#dc2626' : '#1C1C1C' }}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
