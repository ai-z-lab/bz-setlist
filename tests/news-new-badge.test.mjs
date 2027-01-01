import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// ニュースのNEWは、載せた日（added、なければ date）から7日間は必ず出る（本人「ニュースは1週間NEW」2027-01-02）。
// お知らせ帯を開いた日（localStorage の既読）で消えないことを、index.html の関数そのもので確かめる。
const html = await readFile('index.html', 'utf8');
const start = html.indexOf('function isNewNews(');
assert.ok(start >= 0, 'isNewNews がない');
let depth = 0, src = '';
for (let i = html.indexOf('{', start); i < html.length; i++) {
  if (html[i] === '{') depth++;
  else if (html[i] === '}' && --depth === 0) { src = html.slice(start, i + 1); break; }
}
const at = (iso) => {
  const RealDate = Date;
  const now = new RealDate(iso).getTime();
  class FakeDate extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  // 既読を返す ubStore があっても結果が変わらないこと
  return new Function('Date', 'ubStore', 'ubDate', `${src}\nreturn isNewNews;`)(FakeDate, () => '2099-12-31', () => '2099-12-31');
};

test('既読にしても、載せた日から7日間はNEWが出る', () => {
  const isNew = at('2027-01-02T09:00:00+09:00');
  assert.equal(isNew({ date: '2027-01-01', added: '2027-01-01' }), true);
  assert.equal(isNew({ date: '2026-12-20', added: '2026-12-27' }), true);
});

test('7日たったらNEWは消える', () => {
  const isNew = at('2027-01-08T00:00:00+09:00');
  assert.equal(isNew({ date: '2027-01-01', added: '2027-01-01' }), false);
  assert.equal(isNew({ date: '2027-01-02', added: '2027-01-02' }), true);
});

test('掲載6日目はNEW、8日目はNEWなし（#460）', () => {
  assert.equal(at('2027-01-07T12:00:00+09:00')({ date: '2027-01-01', added: '2027-01-01' }), true);
  assert.equal(at('2027-01-09T12:00:00+09:00')({ date: '2027-01-01', added: '2027-01-01' }), false);
});

test('added が無ければ発表日で数える', () => {
  const isNew = at('2027-01-02T09:00:00+09:00');
  assert.equal(isNew({ date: '2026-12-30' }), true);
  assert.equal(isNew({ date: '2026-12-20' }), false);
});

test('isNewNews は既読（ubStore）を見ない', () => {
  assert.ok(!src.includes('ubStore'), 'isNewNews が既読で消える作りに戻っている');
});
