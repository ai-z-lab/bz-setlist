import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 「自分のカレンダーに入れる」系のボタンが、どれも押された回数を記録すること（本人 2026-12-29「数えるようにして」「他のカレンダーもね」）
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('分類ごとのボタン（入金期限など）は sub-<分類> で数える', () => {
  assert.match(html, /\{key:"payment", file:"bz-payment\.ics"/);
  assert.match(html, /data-sub-feed="\$\{f\.key\}" href="\$\{calendarSubscribeUrl/);
  assert.match(html, /gcBeacon\("sub-"\+a\.dataset\.subFeed\+\(other\?"-other":""\)/);
});

test('別のカレンダーアプリ用のボタンも sub-<分類>-other で数える', () => {
  assert.match(html, /data-sub-feed="\$\{f\.key\}" data-sub-how="other"/);
});

test('URLコピーは分類つき sub-copy-<分類> で数える', () => {
  assert.equal((html.match(/data-copy-feed="\$\{f\.key\}"/g) || []).length, 2);
  assert.match(html, /gcEvent\("sub-copy-"\+/);
});

test('まとめて入れるボタンを「1件だけGoogleカレンダーに追加」と二重に数えない', () => {
  assert.match(html, /a\.calendarGcalLink\[href\^="https:\/\/calendar\.google\.com\/"\]/);
});

test('AndroidのGoogleカレンダー設定ページのボタンは sub-android-settings で数える（1件追加と混ぜない）', () => {
  assert.match(html, /data-gc-settings="1" href="https:\/\/calendar\.google\.com\/calendar\/u\/0\/r\/settings\/addbyurl"/);
  assert.match(html, /gcBeacon\("sub-android-settings"/);
});
