import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabase', () => ({ supabase: {} }));
vi.useFakeTimers();

const reply = (status, body = {}) => ({ status, json: async () => body });
const run = async (...replies) => {
  const fetchMock = vi.fn();
  replies.forEach((r) => (r instanceof Error ? fetchMock.mockRejectedValueOnce(r) : fetchMock.mockResolvedValueOnce(r)));
  vi.stubGlobal('fetch', fetchMock);
  const { fetchAthlete } = await import('./AthleteStableEntry.jsx');
  const p = fetchAthlete('token');
  await vi.runAllTimersAsync();
  return { result: await p, calls: fetchMock.mock.calls.length };
};
const athlete = { ok: true, athlete: { athlete_id: 'a1', name: 'Sam' } };

afterEach(() => vi.unstubAllGlobals());

describe('fetchAthlete', () => {
  it('returns the athlete', async () => {
    const { result } = await run(reply(200, athlete));
    expect(result).toMatchObject({ kind: 'ok', athlete: { id: 'a1', name: 'Sam' } });
  });
  it('retries a dropped connection and a busy server, then succeeds', async () => {
    const { result, calls } = await run(new TypeError('Failed to fetch'), reply(503), reply(200, athlete));
    expect(result.kind).toBe('ok');
    expect(calls).toBe(3);
  });
  it('reports offline, not signed out, when it never gets through', async () => {
    const { result, calls } = await run(new TypeError('x'), reply(503), reply(500));
    expect(result.kind).toBe('offline');
    expect(calls).toBe(3);
  });
  it('only a 401 or 403 ends the sign-in', async () => {
    expect((await run(reply(401))).result.kind).toBe('signed-out');
    expect((await run(reply(403))).result.kind).toBe('not-athlete');
  });
});
