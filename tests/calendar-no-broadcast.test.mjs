import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBzData } from '../scripts/lib/bz-data.mjs';

// カレンダーはライブ・チケット受付・グッズだけ。テレビ・ラジオの出演や放送、会報の発送などはニュースだけに載せる
// （本人の決まり 2026-12-14。12/31に紅白がカレンダーに入ったままだった件の再発防止、本人「なんでいれてんの？」）。
// チケット受付（先行・リセール等）は、名前に「番組特別受付」などが入っても対象外。
const TICKET_TYPES = new Set(['entry_start', 'entry_deadline', 'lottery_result', 'payment_deadline', 'general_sale', 'door_sale', 'resale']);
const BROADCAST_IN_NAME = /紅白|NHK|テレビ|ラジオ|TV|生出演|番組|特番|放送|オンエア|O\.A|会報|インタビュー|雑誌|発送予定/;
const BROADCAST_IN_DESC = /放送|オンエア|O\.A/;
const { data } = await loadBzData();

test('カレンダーにテレビ・ラジオ出演や会報の発送などが入っていない', () => {
  const bad = [];
  for (const e of data.calendarEvents || []) {
    if (TICKET_TYPES.has(e.type)) continue;
    const name = [e.title, e.venue, e.tour].join(' ');
    const hit = name.match(BROADCAST_IN_NAME) || String(e.description || '').match(BROADCAST_IN_DESC);
    if (hit) bad.push(`${e.id}（「${hit[0]}」）`);
  }
  assert.deepEqual(bad, [], `テレビ・ラジオ・会報などはカレンダーではなくニュースへ: ${bad.join(', ')}`);
});
