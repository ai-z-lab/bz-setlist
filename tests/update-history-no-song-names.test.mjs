import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBzData } from '../scripts/lib/bz-data.mjs';

// お知らせ（更新履歴）にはセトリの曲名を出さない（ネタバレ防止。本人の指示、2026-12-11、Issue #359）。
// トップの「最近の更新」には「セトリの曲名は、このページには出しません」と書いてある。
// 公式ニュースで発表された曲（紅白の歌唱曲など）はセトリではないので対象外。
const { data } = await loadBzData();
const songs = new Set((data.setlists || []).map((r) => String(r.song).trim().toLowerCase()));
const NEWS_ITEM = /紅白/;

test('更新履歴に、セトリの曲名を「」で書いていない', () => {
  for (const h of data.updateHistory || []) {
    for (const item of h.items || []) {
      if (NEWS_ITEM.test(item)) continue;
      for (const m of String(item).matchAll(/「([^」]+)」/g)) {
        assert.ok(!songs.has(m[1].trim().toLowerCase()), `${h.date}「${h.title}」に曲名「${m[1]}」がある: ${item}`);
      }
      assert.ok(!/曲目「/.test(item), `${h.date}「${h.title}」に曲順と曲名がある: ${item}`);
    }
  }
});
