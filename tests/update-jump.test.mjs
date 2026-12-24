import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadBzData } from '../scripts/lib/bz-data.mjs';

// お知らせ（更新履歴）のセトリ・プレイリストの行を押すと、そのツアーのタブ・公演へ飛ぶ（本人の要望 2026-12-24）。
// 行から公演が見つかることを、index.html の関数そのものを取り出して確かめる。
const { data } = await loadBzData();
const html = await readFile('index.html', 'utf8');
const pick = (name) => {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} がない`);
  let depth = 0;
  for (let i = html.indexOf('{', start); i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(name);
};
const src = ['ubNorm', 'showDateKey', 'updateItemShows'].map(pick).join('\n');
const updateItemShows = new Function('data', 'window', `function tours(){return data.tours||[]}\n${src}\nreturn updateItemShows;`)(data, { BZ_DATA: data });
const ids = (title, item, extra = {}) => updateItemShows({ title, ...extra }, item).map((s) => s.id);

test('本文のツアー名と日付から公演が見つかる', () => {
  assert.deepEqual(ids('セットリストを追加しました', "B'z presents LIVE FRIENDS（2021/11/16・11/17 東京ガーデンシアター）のセットリストを追加"), ['2021-11-16-live-friends-tokyo1', '2021-11-17-live-friends-tokyo2']);
  const ishikawa = ids('プレイリストを追加しました', 'Koshi Inaba LIVE 2026-2027 ～enV～ 石川（12/20）のSpotifyプレイリストを追加');
  assert.equal(ishikawa.length, 1);
  assert.equal(data.shows.find((s) => s.id === ishikawa[0]).tour, 'enV');
});

test('公演名が本文にない行は showIds を使う', () => {
  assert.deepEqual(ids('プレイリスト更新', 'Spotify のプレイリストリンクを2公演分追加', { showIds: ['2021-11-16-live-friends-tokyo1'] }), ['2021-11-16-live-friends-tokyo1']);
});

test('ニュース・カレンダーの行は飛ばない', () => {
  assert.deepEqual(ids('ニュースとカレンダーを更新しました', '稲葉浩志 enV アリーナ公演（1/9神戸〜1/31横浜）のリセールを追加'), []);
});

test('更新履歴の showIds は実在する公演', () => {
  const known = new Set(data.shows.map((s) => s.id));
  for (const h of data.updateHistory || []) for (const id of h.showIds || []) assert.ok(known.has(id), `${h.date}「${h.title}」の showIds に ${id}`);
});
