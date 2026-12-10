import test from 'node:test';
import assert from 'node:assert/strict';
import { planYesterday, MAX_WAIT_SECONDS } from '../scripts/yesterday-plan.mjs';

test('日本時間の0時すぎ〜昼前は、待たずに昨日を取る', () => {
  assert.deepEqual(planYesterday(new Date('2026-12-10T15:30:00Z')), { day: '2026-12-10', waitSeconds: 0, skip: false }); // 12/11 0:30
  assert.deepEqual(planYesterday(new Date('2026-12-10T22:50:00Z')), { day: '2026-12-10', waitSeconds: 0, skip: false }); // 12/11 7:50
});

test('昼以降は、その日が終わる(翌0:02)まで待つ', () => {
  const p = planYesterday(new Date('2026-12-10T12:00:00Z')); // 12/10 21:00
  assert.equal(p.day, '2026-12-10');
  assert.equal(p.waitSeconds, 3 * 3600 + 2 * 60);
  assert.equal(p.skip, false);
});

test('待ちが長すぎる(6時間の上限を超える)ときは見送る', () => {
  const p = planYesterday(new Date('2026-12-10T04:00:00Z')); // 12/10 13:00
  assert.equal(p.day, '2026-12-10');
  assert.ok(p.waitSeconds > MAX_WAIT_SECONDS);
  assert.equal(p.skip, true);
});
