import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jstDate, jstDayRange, fetchDayStats, defaultDays, calendarAdds } from '../scripts/fetch-goatcounter-stats.mjs';

test('日本時間の日付と範囲', () => {
  assert.equal(jstDate(new Date('2026-12-01T15:30:00Z')), '2026-12-02');
  assert.deepEqual(jstDayRange('2026-12-01'), { start: '2026-11-30T15:00:00Z', end: '2026-12-01T15:00:00Z' });
});

test('API の結果をまとめる(ページ送り・イベント分け・プレイリスト集計)', async () => {
  const calls = [];
  const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });
  const fetchImpl = async (url, opts) => {
    calls.push(url);
    assert.equal(opts.headers.Authorization, 'Bearer t');
    const u = new URL(url);
    if (u.pathname.endsWith('/stats/total')) return json({ total: 432, total_events: 12 });
    if (u.pathname.endsWith('/stats/toprefs')) throw new Error('toprefs はイベントも数えるので使わない');
    if (u.pathname.endsWith('/stats/hits/1')) return json({ more: false, refs: [{ name: 't.co', count: 100 }, { name: '', count: 300 }] });
    if (u.pathname.endsWith('/stats/hits')) {
      if (!u.searchParams.get('exclude_paths')) {
        return json({ more: true, hits: [
          { path_id: 1, path: '/bz-setlist/', title: 'top', event: false, count: 400 },
          { path_id: 2, path: 'event-pl-spotify-x', title: 'pl', event: true, count: 5 },
        ] });
      }
      assert.equal(u.searchParams.get('exclude_paths'), '1,2');
      return json({ more: false, hits: [
        { path_id: 3, path: 'event-plg-youtubeMusic-x', title: 'plg', event: true, count: 2 },
        { path_id: 4, path: 'event-tab-cal', title: 'tab', event: true, count: 9 },
        { path_id: 5, path: 'event-from-threads', title: 'Threadsの告知から開いた', event: true, count: 4 },
      ] });
    }
    throw new Error('unexpected ' + url);
  };
  const r = await fetchDayStats('2026-12-01', { token: 't', fetchImpl, sleep: async () => {}, now: new Date('2026-12-01T14:30:00Z') });
  assert.equal(r.visits, 420);
  assert.equal(r.playlistClicks, 7);
  assert.equal(r.pages.length, 1);
  assert.equal(r.events.length, 4);
  assert.deepEqual(r.announceOpens, { threads: 4, x: 0 });
  assert.equal(r.complete, false);
  // 流入元はページ(訪問)だけ。合計がページの数と一致する
  assert.deepEqual(r.topReferrers, [{ name: '(なし・直接)', count: 300 }, { name: 't.co', count: 100 }]);
  assert.equal(r.topReferrers.reduce((n, x) => n + x.count, 0), r.pages[0].count);
  assert.equal(r.pages[0].id, undefined);
  assert.equal(calls.length, 4);
});

test('トークンが無いときは何もせず正常終了する', () => {
  const script = fileURLToPath(new URL('../scripts/fetch-goatcounter-stats.mjs', import.meta.url));
  const env = { ...process.env };
  delete env.GOATCOUNTER_TOKEN;
  const out = execFileSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.match(out, /スキップ/);
});

test('日付を省いたとき：深夜は昨日だけ、正午以降は昨日と今日', () => {
  assert.deepEqual(defaultDays(new Date('2026-12-02T15:20:00Z')), ['2026-12-02']); // 12/3 0:20
  assert.deepEqual(defaultDays(new Date('2026-12-02T21:20:00Z')), ['2026-12-02']); // 12/3 6:20
  assert.deepEqual(defaultDays(new Date('2026-12-02T14:30:00Z')), ['2026-12-01', '2026-12-02']); // 12/2 23:30
});

test('一時的な 404 は取り直す', async () => {
  let n = 0;
  const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/stats/total')) {
      n++;
      if (n === 1) return { ok: false, status: 404, json: async () => ({}), text: async () => '{"error":"not found"}' };
      return json({ total: 10, total_events: 2 });
    }
    return json({ more: false, hits: [] });
  };
  const r = await fetchDayStats('2026-12-01', { token: 't', fetchImpl, sleep: async () => {} });
  assert.equal(r.visits, 8);
  assert.equal(n, 2);
});

test('自分のカレンダーに入れるボタンの回数を分類ごとにまとめる', () => {
  const ev = (path, count) => ({ path, count, event: true });
  const r = calendarAdds([
    ev('event-sub-payment', 2), ev('event-sub-payment-other', 1), ev('event-sub-copy-payment', 1),
    ev('event-sub-live', 3), ev('event-sub-copy', 9), ev('event-gcal-one', 2), ev('event-ics-one', 1), ev('event-tab-calendar', 7), ev('event-sub-android-settings', 1),
  ]);
  assert.deepEqual(r, { live: 3, ticket: 0, payment: 4, goods: 0, all: 0, oneByOne: 3, androidSettings: 1 });
});
