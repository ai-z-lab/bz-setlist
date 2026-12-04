import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBzData } from '../scripts/lib/bz-data.mjs';

// 「最近の更新」に「ニュース」と書いた日は、その日に実際にニュースが入っていること。
// （2026-12-04：12/3に「ニュースを更新」と出たのに、一番上のニュースが12/2のままに見えた件の再発防止）
// ニュースの date は発表日、added はアプリに載せた日（日本時間）。2026-12-04以降の更新から必須。
const RULE_START = '2026-12-04';
const { data } = await loadBzData();
const news = data.news || [];

test('ニュースの added は発表日（date）より前にならない', () => {
  for (const n of news) {
    if (n.added) assert.ok(n.added >= n.date, `${n.title}: added ${n.added} < date ${n.date}`);
  }
});

test('「最近の更新」でニュースに触れた日は、その日に added のニュースがある', () => {
  for (const h of data.updateHistory || []) {
    const date = String(h.date).replace(/\//g, '-');
    if (date < RULE_START || !String(h.title).includes('ニュース')) continue;
    const added = news.filter((n) => n.added === date);
    assert.ok(added.length > 0, `${date}「${h.title}」に対応するニュース（added: "${date}"）がない`);
  }
});

test('2026-12-04以降に足したニュースには added がある', () => {
  for (const n of news) {
    if (n.date >= RULE_START) assert.ok(n.added, `${n.title}: added がない`);
  }
});
