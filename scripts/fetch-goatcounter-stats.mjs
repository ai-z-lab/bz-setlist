// GoatCounter の API から日別のアクセス数を取り、stats/YYYY-MM-DD.json と stats/latest.json に書く。
// 使い方: GOATCOUNTER_TOKEN=... node scripts/fetch-goatcounter-stats.mjs [YYYY-MM-DD ...]
// 日付を省くと、日本時間の正午より前は「昨日」だけ、正午以降は「昨日と今日」を取る
// (深夜0時すぎの実行で、朝の報告用の latest.json が昨日の丸一日分になるように)。
// トークンが無いときは何もせず正常終了する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const API_BASE = 'https://bz-setlist.goatcounter.com/api/v0';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 日本時間の YYYY-MM-DD
export function jstDate(d = new Date()) {
  return new Date(d.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

// 日付を省いたときに取る日。正午前は昨日だけ(latest.json を昨日のままにする)。
export function defaultDays(now = new Date()) {
  const yesterday = jstDate(new Date(now.getTime() - 24 * 3600 * 1000));
  const jstHour = new Date(now.getTime() + 9 * 3600 * 1000).getUTCHours();
  return jstHour < 12 ? [yesterday] : [yesterday, jstDate(now)];
}

// 日本時間のその日 0:00〜翌日 0:00 を UTC の時刻で返す(API は1時間単位)
export function jstDayRange(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`日付の形式が違います: ${day}`);
  const start = new Date(`${day}T00:00:00+09:00`);
  const end = new Date(start.getTime() + 24 * 3600 * 1000);
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { start: iso(start), end: iso(end) };
}

function makeGet(token, fetchImpl, sleep) {
  return async function get(endpoint, params) {
    const qs = new URLSearchParams(params).toString();
    const url = `${API_BASE}${endpoint}?${qs}`;
    let lastError = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      if (res.status === 429) {
        const wait = Number(res.headers?.get?.('X-Rate-Limit-Reset')) || 2;
        await sleep(wait * 1000);
        continue;
      }
      // 2026-12-01・02 に /stats/total が一時的に 404 を返し、取り直すと通った。404 も少し待って取り直す。
      if (res.status === 404 && attempt < 3) {
        lastError = `GoatCounter API ${endpoint} が 404 を返しました`;
        await sleep(5000);
        continue;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`GoatCounter API ${endpoint} が ${res.status} を返しました: ${body.slice(0, 200)}`);
      }
      await sleep(300); // 1秒4回までの制限に余裕を持たせる
      return res.json();
    }
    throw new Error(lastError || `GoatCounter API ${endpoint} が混雑していて取れませんでした`);
  };
}

// アプリの CALENDAR_SUB_FEEDS と同じ分類
export const CALENDAR_FEED_KEYS = ['live', 'ticket', 'payment', 'goods', 'all'];
export function calendarAdds(events, sum = (l) => l.reduce((n, h) => n + h.count, 0)) {
  const out = {};
  for (const k of CALENDAR_FEED_KEYS) {
    out[k] = sum(events.filter((h) => h.path === `event-sub-${k}` || h.path === `event-sub-${k}-other` || h.path === `event-sub-copy-${k}`));
  }
  out.oneByOne = sum(events.filter((h) => h.path === 'event-gcal-one' || h.path === 'event-ics-one'));
  // Androidの「Googleカレンダーの設定ページを開く」（どの分類を入れたかは分からない）
  out.androidSettings = sum(events.filter((h) => h.path === 'event-sub-android-settings'));
  return out;
}

export async function fetchDayStats(day, { token, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = new Date() } = {}) {
  const get = makeGet(token, fetchImpl, sleep);
  const range = jstDayRange(day);

  const total = await get('/stats/total', range);

  // ページ・イベントごとの数。100件ずつ、取ったものを除外しながら全部取る。
  const seen = new Map();
  for (let page = 0; page < 50; page++) {
    const params = { ...range, limit: '100' };
    if (seen.size) params.exclude_paths = [...seen.keys()].join(',');
    const r = await get('/stats/hits', params);
    let added = 0;
    for (const h of r.hits || []) {
      if (seen.has(h.path_id)) continue;
      seen.set(h.path_id, { id: h.path_id, path: h.path, title: h.title || '', event: !!h.event, count: h.count ?? 0 });
      added++;
    }
    if (!r.more || added === 0) break;
  }
  const hits = [...seen.values()].sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));

  const pages = hits.filter((h) => !h.event);
  const events = hits.filter((h) => h.event);

  // 流入元はページを開いた分(訪問)だけで数える。/stats/toprefs はボタン操作(イベント)も数えて
  // 訪問より多くなる(2026-12-09 は訪問6に対し Threads 16)ので、ページごとのリファラを足し合わせる。
  let topReferrers = [];
  let referrersError;
  try {
    const byName = new Map();
    for (const p of pages) {
      for (let offset = 0; offset < 1000; offset += 100) {
        const r = await get(`/stats/hits/${p.id}`, { ...range, limit: '100', offset: String(offset) });
        const list = r.refs || r.stats || [];
        for (const x of list) {
          const name = x.name || '(なし・直接)';
          byName.set(name, (byName.get(name) || 0) + (x.count ?? 0));
        }
        if (!r.more || list.length === 0) break;
      }
    }
    topReferrers = [...byName].map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 20);
  } catch (e) {
    referrersError = String(e.message || e).slice(0, 200);
  }
  for (const h of hits) delete h.id;
  const sum = (list) => list.reduce((n, h) => n + h.count, 0);

  return {
    date: day,
    timezone: 'Asia/Tokyo',
    fetchedAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    complete: now.getTime() >= new Date(range.end).getTime(),
    // total はイベント(ボタンのクリック等)を含むので、それを引いた数を訪問数にする
    visits: Math.max(0, (total.total ?? 0) - (total.total_events ?? 0)),
    eventCount: total.total_events ?? 0,
    playlistClicks: sum(events.filter((h) => /^event-plg?-/.test(h.path))),
    // 告知リンク（?from=threads / ?from=x）から開かれた回数。Issue #370
    announceOpens: {
      threads: sum(events.filter((h) => h.path === 'event-from-threads')),
      x: sum(events.filter((h) => h.path === 'event-from-x')),
    },
    // 「自分のカレンダーに入れる」系のボタンが押された回数。分類ごと（ボタン・別アプリ用・URLコピーを合計）と、1件ずつの追加
    calendarAdds: calendarAdds(events, sum),
    topReferrers,
    ...(referrersError ? { referrersError } : {}),
    pages,
    events,
  };
}

async function main() {
  const token = process.env.GOATCOUNTER_TOKEN;
  if (!token) {
    console.log('GOATCOUNTER_TOKEN が未設定のため、取得をスキップしました(リポジトリの Secrets に登録すると動きます)。');
    return;
  }
  const now = new Date();
  const days = process.argv.slice(2).length
    ? process.argv.slice(2)
    : defaultDays(now);

  const dir = path.join(ROOT, 'stats');
  fs.mkdirSync(dir, { recursive: true });
  let latest = null;
  for (const day of days) {
    const data = await fetchDayStats(day, { token, now });
    fs.writeFileSync(path.join(dir, `${day}.json`), JSON.stringify(data, null, 2) + '\n');
    console.log(`${day}: 訪問 ${data.visits}（告知から Threads ${data.announceOpens.threads}・X ${data.announceOpens.x}） / プレイリストのクリック ${data.playlistClicks}`);
    if (!latest || day > latest.date) latest = data;
  }
  // 過去の日付を取り直したときに latest.json を古い日へ戻さない
  const latestFile = path.join(dir, 'latest.json');
  let current = null;
  try { current = JSON.parse(fs.readFileSync(latestFile, 'utf8')).date; } catch {}
  if (latest && (!current || latest.date >= current)) fs.writeFileSync(latestFile, JSON.stringify(latest, null, 2) + '\n');
}

// 失敗したときの切り分け用。公開ログに出るので、状態コードと「bz-setlist に権限があるか」だけを出す。
async function diagnose(token) {
  const h = { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  for (const ep of ['/me', '/sites', '/stats/total', '/stats/hits']) {
    try {
      const res = await fetch(`${API_BASE}${ep}`, h);
      let note = '';
      if (ep === '/sites' && res.ok) {
        const body = await res.json().catch(() => ({}));
        const codes = (body.sites || []).map((x) => x.code);
        note = ` サイト数=${codes.length} bz-setlistあり=${codes.includes('bz-setlist')}`;
      } else if (!res.ok) {
        note = ' ' + (await res.text().catch(() => '')).slice(0, 120);
      }
      console.error(`診断 ${ep}: ${res.status}${note}`);
    } catch (e) {
      console.error(`診断 ${ep}: ${e.message}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (e) => {
    console.error(e.message);
    if (process.env.GOATCOUNTER_TOKEN) await diagnose(process.env.GOATCOUNTER_TOKEN);
    process.exit(1);
  });
}
