// 受付開始・リセール開始などが、開始時刻を過ぎただけで「終了済み」に回らないことを確かめる（2026-12-11 の再発防止）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const BZ = JSON.parse(html.match(/window\.BZ_DATA = (\{.*\});/)[1]);
const a = html.indexOf('function calendarEvents()');
const b = html.indexOf('function calendarIcsExportableEvents');
const api = new Function('data', html.slice(a, b) + ';return {calendarEventEndDate};')(BZ);
const jst = (s) => new Date(`${s}:00+09:00`).getTime();
const endOf = (event) => api.calendarEventEndDate({ description: '', ...event }).getTime();

test('説明文の受付期間（終わりの年なし）を締切として使う', () => {
  assert.equal(endOf({ id: 'x', type: 'entry_start', date: '2026-12-11', time: '18:00',
    description: '受付期間：2026/12/11 18:00～12/20 23:59。' }), jst('2026-12-20T23:59'));
});

test('年をまたぐ受付期間', () => {
  assert.equal(endOf({ id: 'x', type: 'entry_start', date: '2026-12-25', time: '12:00',
    description: '申込期間：2026/12/25 12:00 ～ 1/6 23:59。' }), jst('2027-01-06T23:59'));
});

test('説明文に期間がなければ、同じidの締切イベントを使う', () => {
  const ev = BZ.calendarEvents.find(e => e.id === '2026-12-04-env-hall-group-15-resale-party-start');
  assert.ok(ev, 'テスト用のイベントがない');
  assert.equal(endOf(ev), jst('2026-12-11T10:59'));
});

test('ライブは開始時刻のまま（受付の締切を探さない）', () => {
  assert.equal(endOf({ id: '2026-12-11-x-start', type: 'live', date: '2026-12-11', time: '18:00',
    description: '2026/12/11 18:00～12/20 23:59' }), jst('2026-12-11T18:00'));
});

test('締切イベントがある受付開始は、締切より前に終了済みにならない', () => {
  const closes = new Map(BZ.calendarEvents
    .filter(e => e.type === 'entry_deadline' && /entry-deadline$/.test(e.id))
    .map(e => [e.id.replace(/^\d{4}(?:-\d{2}-\d{2})?-/, ''), e]));
  let checked = 0;
  for (const ev of BZ.calendarEvents.filter(e => e.type === 'entry_start' && /entry-start$/.test(e.id))) {
    const close = closes.get(ev.id.replace(/^\d{4}(?:-\d{2}-\d{2})?-/, '').replace(/entry-start$/, 'entry-deadline'));
    if (!close || close.date < ev.date) continue;
    assert.ok(endOf(ev) >= jst(`${close.date}T${close.time || '23:59'}`), ev.id);
    checked++;
  }
  assert.ok(checked > 10);
});
