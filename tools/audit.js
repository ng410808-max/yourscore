#!/usr/bin/env node
/* 점수 품질 점검: node tools/audit.js
 * 1) 가중치 합 2) 단조성(좋아지면 점수도 올라야 함) 3) 극단값 4) 대표 인물 점수
 * 5) 항목별 영향력(한 항목을 최저→최고로 바꿀 때 점수 변화) 6) 소득 모델 vs 국세청 전수자료
 */
'use strict';
const Y = require('../config.js');
global.window = {};
require('../calibration.js');
const CAL = global.window.YS_CALIB;
const QS = Y.QUESTIONS;
let fail = 0;
const ok = (cond, msg) => { if (!cond) { fail++; console.log('  ✗ ' + msg); } };

function score(sex, a) {
  const c = Y.ctxOf(sex, a);
  let raw = 0; const parts = {};
  for (const q of QS) { const e = Y.evaluate(q, c, a[q.id]); raw += q.weight[sex] * e.v; parts[q.id] = q.weight[sex] * e.v; }
  const final = Y.toFinal(raw, sex, CAL), top = Y.topPercent(final, sex, CAL);
  return { final, top, grade: Y.gradeOf(top).g, parts };
}
const idx = (id, label) => Y.optionsOf(QS.find(q => q.id === id), 'male').findIndex(o => o.label === label);
const base = sex => ({
  age: 31, income: Y.incomeMedianAnnual(sex, '30-34'), job: idx('job', '중소기업'), tenure: 2, education: 2,
  debts: { total: 0, high: false }, assets: 12000, housing: 2, height: Math.round(Y.HEIGHT[sex].mean['30-34']),
  weight: sex === 'male' ? 74 : 56, face: 1, parentAsset: 23860, parentCare: 2, personality: 2, saving: 1, smoke: 1, exercise: 1, drink: 2
});

console.log('1) 가중치 합');
for (const s of ['male', 'female']) { const w = QS.reduce((a, q) => a + q.weight[s], 0); console.log(`  ${s}: ${w}`); ok(Math.abs(w - 100) < 1e-9, s + ' 가중치 합이 100이 아님'); }

console.log('2) 단조성');
for (const s of ['male', 'female']) {
  let prev = -1;
  for (const inc of [0, 1500, 3000, 4500, 6000, 8000, 10000, 15000, 30000, 100000]) { const f = score(s, Object.assign(base(s), { income: inc })).final; ok(f >= prev, `${s} 소득 ${inc}에서 점수 하락`); prev = f; }
  prev = -1;
  for (const as of [0, 3000, 8000, 15000, 30000, 100000, 500000]) { const f = score(s, Object.assign(base(s), { assets: as })).final; ok(f >= prev, `${s} 자산 ${as}에서 점수 하락`); prev = f; }
  prev = 1e9;
  for (const d of [0, 3000, 10000, 20000, 40000]) { const f = score(s, Object.assign(base(s), { debts: { total: d, high: false } })).final; ok(f <= prev + 1e-9, `${s} 대출 ${d}에서 점수 상승`); prev = f; }
  ok(score(s, Object.assign(base(s), { debts: { total: 3000, high: true } })).final < score(s, Object.assign(base(s), { debts: { total: 3000, high: false } })).final, s + ' 고금리 대출 감점 없음');
}

console.log('3) 극단값 (모든 값 0~100 범위, NaN 없음)');
for (const s of ['male', 'female']) {
  const extremes = [
    Object.assign(base(s), { income: 0, assets: 0, debts: { total: 500000, high: true }, parentAsset: 0, weight: 150, height: s === 'male' ? 150 : 140, age: 49 }),
    Object.assign(base(s), { income: 10000000, assets: 10000000, parentAsset: 10000000, age: 20 }),
    Object.assign(base(s), { weight: 35, height: 200 })
  ];
  for (const a of extremes) { const r = score(s, a); ok(Number.isFinite(r.final) && r.final >= 0 && r.final <= 100, `${s} 극단값 점수 ${r.final}`); }
}

console.log('4) 대표 인물');
const J = l => idx('job', l);
const personas = [
  ['평범한 31세 남성 (모든 값 중위)', 'male', base('male')],
  ['평범한 31세 여성 (모든 값 중위)', 'female', base('female')],
  ['28세 여성 간호사, 연 4,200, 자산 5천', 'female', Object.assign(base('female'), { age: 28, income: 4200, job: J('간호사'), assets: 5000, tenure: 3 })],
  ['34세 남성 대기업, 연 7,500, 자산 3억·대출 2억', 'male', Object.assign(base('male'), { age: 34, income: 7500, job: J('대기업'), assets: 30000, debts: { total: 20000, high: false }, tenure: 4, education: 3 })],
  ['36세 남성 스타트업 대표, 연 1억 2천, 자산 5억', 'male', Object.assign(base('male'), { age: 36, income: 12000, job: J('스타트업 창업 · 대표'), assets: 50000, tenure: 4 })],
  ['29세 남성 실업급여 구직 중, 연 0, 자산 2천', 'male', Object.assign(base('male'), { age: 29, income: 0, job: J('실업급여 받으며 구직 중'), assets: 2000, tenure: 2 })],
  ['33세 여성 자산 20억으로 쉬는 중 (임대소득 6천)', 'female', Object.assign(base('female'), { age: 33, income: 6000, job: J('자산 · 임대소득으로 쉬는 중'), assets: 200000, tenure: 3, housing: 4 })],
  ['42세 남성 의사, 연 3억, 자산 20억', 'male', Object.assign(base('male'), { age: 42, income: 30000, job: J('의사 · 치과의사 · 한의사'), assets: 200000, education: 5, tenure: 5, housing: 4 })],
  ['26세 여성 대학원생, 연 1,500', 'female', Object.assign(base('female'), { age: 26, income: 1500, job: J('학생 · 대학원생'), assets: 1000, tenure: 0, education: 4, housing: 2 })],
  ['31세 남성 카드론 3천·자산 0·흡연', 'male', Object.assign(base('male'), { income: 3000, assets: 0, debts: { total: 3000, high: true }, smoke: 0, exercise: 0 })]
];
for (const [name, s, a] of personas) { const r = score(s, a); console.log(`  ${r.final.toFixed(1).padStart(5)}점 ${r.grade.padEnd(2)} 상위 ${r.top.toFixed(1).padStart(4)}%  ${name}`); }

console.log('5) 항목별 영향력 (중위 인물에서 해당 항목만 최저→최고)');
for (const s of ['male', 'female']) {
  const b = base(s), rows = [];
  const lohi = {
    age: [49, s === 'male' ? 28 : 26], income: [0, 30000], job: [J('아르바이트 · 단기 일자리'), J('의사 · 치과의사 · 한의사')], tenure: [0, 5], education: [0, 5],
    debts: [{ total: 40000, high: true }, { total: 0, high: false }], assets: [0, 200000], housing: [0, 4], height: [s === 'male' ? 160 : 148, s === 'male' ? 188 : 174],
    weight: [s === 'male' ? 105 : 85, s === 'male' ? 68 : 52], face: [0, 4], parentAsset: [0, 300000], parentCare: [0, 3], personality: [0, 3], saving: [0, 3], smoke: [0, 1], exercise: [0, 2], drink: [0, 3]
  };
  for (const q of QS) { const [lo, hi] = lohi[q.id]; const d = score(s, Object.assign({}, b, { [q.id]: hi })).final - score(s, Object.assign({}, b, { [q.id]: lo })).final; rows.push([q.name, d]); }
  rows.sort((x, y) => y[1] - x[1]);
  console.log(`  [${s}] ` + rows.map(([n, d]) => `${n} ${d.toFixed(1)}`).join(' · '));
}

console.log('6) 소득 모델 검증: 20~49세 남녀 혼합 분포 vs 국세청 전수자료 경계');
{
  // 인구 가중(대략): 나이대별 동일, 남 55%·여 45%
  const pts = [[8942, 10], [6442, 20], [5005, 30], [3387, 50]];
  for (const [x, top] of pts) {
    let acc = 0, n = 0;
    for (const b of Y.AGE_BANDS) for (const [s, w] of [['male', 0.55], ['female', 0.45]]) { acc += w * (1 - Y.incomeCdf(s, b, x)); n += w; }
    console.log(`  연 ${x}만원: 모델 상위 ${(acc / n * 100).toFixed(1)}% / 국세청(전 연령·단시간 포함) 상위 ${top}%`);
  }
}
console.log(fail ? `\n실패 ${fail}건` : '\n모든 자동 점검 통과');
process.exit(fail ? 1 : 0);
