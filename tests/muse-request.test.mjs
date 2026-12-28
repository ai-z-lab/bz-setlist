// アプリのデータ・画面を変えるブランチには、同じブランチで shared/notes.md に
// Muse宛ての確認依頼（「## YYYY-MM-DD / Claude → Muse / 確認依頼：…」）を入れる（CLAUDE.md の決まり）。
// トラッカーで依頼の出し漏れが続いた件（2026-12-29）を受け、こちらもテストで検出する。
// main との差分を見るので、main の上（差分なし）では何も検査しない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// 自動取得（stats/・data/official-news.json・data/1000wave-*）は対象外。
export function needsMuseRequest(file) {
  if (/^data\/(official-news\.json|1000wave)/.test(file)) return false;
  return /^(index\.html|bz-[a-z]+\.ics|data\/)/.test(file);
}

test('needsMuseRequest：対象と対象外', () => {
  assert.equal(needsMuseRequest('index.html'), true);
  assert.equal(needsMuseRequest('bz-ticket.ics'), true);
  assert.equal(needsMuseRequest('data/playlist-batch.json'), true);
  assert.equal(needsMuseRequest('data/1000wave-env.json'), false);
  assert.equal(needsMuseRequest('stats/2026-12-28.json'), false);
  assert.equal(needsMuseRequest('tests/a.test.mjs'), false);
});

test('アプリを変えたら、同じブランチで shared/notes.md にMuse宛ての確認依頼がある', (t) => {
  let base = null;
  for (const ref of ['origin/main', 'main']) {
    try { base = git('merge-base', 'HEAD', ref); break; } catch {}
  }
  if (!base) { t.skip('git の main が見つからないので省略'); return; }
  const targets = git('diff', '--name-only', base).split('\n').filter(Boolean).filter(needsMuseRequest);
  if (targets.length === 0) return;
  const notesDiff = git('diff', base, '--', 'shared/notes.md');
  assert.match(
    notesDiff,
    /^\+## \d{4}-\d{2}-\d{2} \/ Claude → Muse \/ 確認依頼/m,
    `アプリを変えています（${targets.join(', ')}）。同じブランチで shared/notes.md の末尾に確認依頼を足してください。`,
  );
});
