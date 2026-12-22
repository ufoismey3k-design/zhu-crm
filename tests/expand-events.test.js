/**
 * expand_events 回归测试（Node 等价实现）
 *
 * 背景：CHANGELOG 2026-12-22 记录了 RRULE 展开的 6/6 Node 等价测试，
 * 但仓库里没有留下测试文件。本文件把 api/events.php 的 expand_events()
 * 逐行等价移植到 JS，覆盖历史 6 个用例 + YEARLY（新增的年度提醒）。
 *
 * 注意：这是"等价实现"测试，不是直接跑 PHP。改动 expand_events 时，
 * 请同时同步本文件的移植版本，否则测试会失去意义。
 * 运行：node tests/expand-events.test.js
 */
'use strict';
const assert = require('assert');

// ---- JS port of expand_events (must stay in sync with api/events.php) ----
function expandEvents(items, from, to) {
  const out = [];
  const dowMap = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
  const dayMs = 86400000;
  const parse = s => new Date(s.replace(' ', 'T')).getTime();
  const fmt = ms => { const d = new Date(ms); const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  const fmtDate = ms => fmt(ms).slice(0, 10);
  const addDays = (base, n) => base + n * dayMs;
  const addMonths = (base, n) => { const d = new Date(base); const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + n);
    const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, dim)); return d.getTime(); };
  const addYears = (base, n) => addMonths(base, n * 12);
  const tFrom = parse(from + ' 00:00:00'), tTo = parse(to + ' 23:59:59');
  for (const e of items) {
    const rule = e.rrule || '';
    const o0 = { ...e, _date: e.starts_at.slice(0, 10) };
    if (!rule) { out.push(o0); continue; }
    const p = {}; rule.split(';').forEach(kv => { const x = kv.split('='); if (x.length === 2) p[x[0]] = x[1]; });
    const freq = p.FREQ || '';
    if (!['DAILY','WEEKLY','MONTHLY','YEARLY'].includes(freq)) { out.push(o0); continue; }
    const interval = Math.max(1, +(p.INTERVAL || 1));
    const count = p.COUNT !== undefined ? +p.COUNT : null;
    const byday = p.BYDAY ? p.BYDAY.split(',').map(d => dowMap[d] ?? -1).filter(d => d >= 0) : [];
    const s0 = parse(e.starts_at), dur = Math.max(0, parse(e.ends_at) - s0);
    const timeOfDay = (new Date(s0).getHours() * 3600 + new Date(s0).getMinutes() * 60) * 1000;
    let until = null;
    if (p.UNTIL) { const m = p.UNTIL.match(/^(\d{4})(\d{2})(\d{2})/); if (m) until = parse(`${m[1]}-${m[2]}-${m[3]} 23:59:59`); }
    const startDay = parse(o0._date + ' 00:00:00');
    const bounded = count !== null || until !== null;
    let k0 = 0;
    if (!bounded) {
      if (freq === 'DAILY') k0 = Math.max(0, Math.floor((tFrom - startDay) / dayMs / interval) - 1);
      else if (freq === 'WEEKLY') k0 = Math.max(0, Math.floor((tFrom - startDay) / (dayMs * 7 * interval)) - 1);
      else if (freq === 'YEARLY') {
        const years = new Date(tFrom).getFullYear() - new Date(startDay).getFullYear();
        k0 = Math.max(0, Math.floor(years / interval) - 1);
      } else {
        const months = (new Date(tFrom).getFullYear() - new Date(startDay).getFullYear()) * 12
                     + new Date(tFrom).getMonth() - new Date(startDay).getMonth();
        k0 = Math.max(0, Math.floor(months / interval) - 1);
      }
    }
    let n = 0;
    for (let k = k0; k < k0 + 5000; k++) {
      let day;
      if (freq === 'DAILY') day = addDays(startDay, k * interval);
      else if (freq === 'WEEKLY') day = addDays(startDay, k * 7 * interval);
      else if (freq === 'YEARLY') {
        day = addYears(startDay, k * interval);
        if (new Date(day).getMonth() !== new Date(startDay).getMonth() || new Date(day).getDate() !== new Date(startDay).getDate()) {
          if (day - dur > tTo) break;
          continue;
        }
      } else {
        day = addMonths(startDay, k * interval);
        if (new Date(day).getDate() !== new Date(startDay).getDate()) {
          if (day - dur > tTo) break;
          continue;
        }
      }
      if (day > tTo + dayMs * 2) break;
      if (day < startDay) continue;
      if (freq === 'WEEKLY' && byday.length) {
        const seriesWeekStart = addDays(startDay, -new Date(startDay).getDay());
        const hits = byday.map(dw => addDays(seriesWeekStart, k * interval * 7 + dw) + timeOfDay).sort((a,b)=>a-b);
        for (const h of hits) {
          if (h < s0) continue;
          n++;
          if (count !== null && n > count) break;
          if (until !== null && h > until) break;
          if (h + dur >= tFrom && h <= tTo) {
            const o = { ...e, _date: fmtDate(h), _start: fmt(h), _end: fmt(h + dur) }; out.push(o);
          }
        }
        continue;
      }
      n++;
      if (count !== null && n > count) break;
      if (until !== null && day > until) break;
      if (day + dur >= tFrom && day <= tTo) {
        const o = { ...e, _date: fmtDate(day), _start: fmt(day), _end: fmt(day + dur) }; out.push(o);
      }
    }
  }
  out.sort((a,b) => String(a._start || a.starts_at).localeCompare(String(b._start || b.starts_at)));
  return out;
}

// ---- helpers ----
const ev = (o) => ({ id: 1, uid: 'x', title: 't', starts_at: '2026-01-01 09:00:00', ends_at: '2026-01-01 10:00:00', rrule: '', ...o });
const dates = (items, from, to) => expandEvents(items, from, to)
  .map(e => e._date || e.starts_at.slice(0, 10))
  .filter(d => d >= from && d <= to); // mirror the visible-window contract of the API
let pass = 0;
function test(name, fn) { fn(); pass++; console.log('  ✓ ' + name); }

console.log('expand_events regression:');

// 1. DAILY respects INTERVAL
test('DAILY INTERVAL=2', () => {
  assert.deepStrictEqual(dates([ev({ rrule: 'FREQ=DAILY;INTERVAL=2' })], '2026-01-01', '2026-01-07'),
    ['2026-01-01','2026-01-03','2026-01-05','2026-01-07']);
});
// 2. WEEKLY BYDAY
test('WEEKLY BYDAY=MO,WE', () => {
  assert.deepStrictEqual(dates([ev({ starts_at: '2025-12-29 09:00:00', rrule: 'FREQ=WEEKLY;BYDAY=MO,WE' })], '2026-01-01', '2026-01-12'),
    ['2026-01-05','2026-01-07','2026-01-12']);
});
// 3. COUNT
test('DAILY COUNT=3', () => {
  assert.deepStrictEqual(dates([ev({ rrule: 'FREQ=DAILY;COUNT=3' })], '2026-01-01', '2026-01-31'),
    ['2026-01-01','2026-01-02','2026-01-03']);
});
// 4. UNTIL
test('DAILY UNTIL=20260103', () => {
  assert.deepStrictEqual(dates([ev({ rrule: 'FREQ=DAILY;UNTIL=20260103T235959Z' })], '2026-01-01', '2026-01-31'),
    ['2026-01-01','2026-01-02','2026-01-03']);
});
// 5. MONTHLY skips nonexistent day
test('MONTHLY on the 31st skips short months', () => {
  assert.deepStrictEqual(dates([ev({ starts_at: '2026-01-31 09:00:00', rrule: 'FREQ=MONTHLY' })], '2026-01-01', '2026-05-31'),
    ['2026-01-31','2026-03-31','2026-05-31']);
});
// 6. unbounded rule starting years ago still finds the current window
test('unbounded DAILY from years ago (window back-compute)', () => {
  const d = dates([ev({ starts_at: '2020-01-01 09:00:00', rrule: 'FREQ=WEEKLY' })], '2026-03-01', '2026-03-07');
  assert.deepStrictEqual(d, ['2026-03-04']); // 2020-01-01 was a Wednesday
});
// 7. bounded rule far in the future still counted from k=0
test('bounded COUNT from far future window', () => {
  assert.deepStrictEqual(dates([ev({ starts_at: '2026-01-01 09:00:00', rrule: 'FREQ=DAILY;COUNT=2' })], '2027-01-01', '2027-12-31'), []);
});
// 8. YEARLY (new: annual reminder)
test('YEARLY repeats on same month/day', () => {
  assert.deepStrictEqual(dates([ev({ starts_at: '2024-05-15 09:00:00', rrule: 'FREQ=YEARLY' })], '2026-01-01', '2028-12-31'),
    ['2026-05-15','2027-05-15','2028-05-15']);
});
// 9. YEARLY INTERVAL=2
test('YEARLY INTERVAL=2', () => {
  assert.deepStrictEqual(dates([ev({ starts_at: '2024-05-15 09:00:00', rrule: 'FREQ=YEARLY;INTERVAL=2' })], '2026-01-01', '2029-12-31'),
    ['2026-05-15','2028-05-15']);
});
// 10. non-recurring master passes through unchanged
test('no rrule passes through', () => {
  assert.deepStrictEqual(dates([ev({ starts_at: '2026-02-02 09:00:00' })], '2026-02-01', '2026-02-28'), ['2026-02-02']);
});

// 11. WEEKLY INTERVAL=2 anchors BYDAY to the series week, not the computed Sunday
test('WEEKLY INTERVAL=2 BYDAY keeps series week', () => {
  assert.deepStrictEqual(dates([ev({ starts_at: '2026-01-05 09:00:00', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE' })], '2026-01-01', '2026-01-31'),
    ['2026-01-05','2026-01-07','2026-01-19','2026-01-21']);
});

console.log(`\n${pass}/${pass} passed`);
