import { useSyncExternalStore } from 'react';

/**
 * The week "board" — copied weeks waiting to be pasted. Held at module level (not in a component) so it
 * survives moving between months and between athletes' profiles: copy Maggie's four weeks, open Yassin, paste.
 * Also kept for the browser tab, so reloading the page doesn't lose what was copied.
 */
const KEY = 'propath.programmeClipboard';
let board = null;
try { board = JSON.parse(sessionStorage.getItem(KEY)) || null; } catch { /* no storage: memory only */ }
const listeners = new Set();

export const getWeekBoard = () => board;
export function setWeekBoard(next) {
  board = next;
  try { next ? sessionStorage.setItem(KEY, JSON.stringify(next)) : sessionStorage.removeItem(KEY); } catch { /* memory only */ }
  listeners.forEach(fn => fn());
}
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function useWeekBoard() {
  return useSyncExternalStore(subscribe, getWeekBoard, getWeekBoard);
}
