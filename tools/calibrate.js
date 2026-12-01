#!/usr/bin/env node
/* 가상 인구 몬테카를로 시뮬레이션 → 점수 보정값(calibration.js) 생성
 * 사용: node tools/calibrate.js [표본수]
 * - 백분위형 문항은 응답 백분위가 균등분포라는 성질을 이용 (v = u)
 * - 항목 간 상관: 가우시안 코퓰라 (사회경제 ses, 외모 looks, 생활습관 life)
 * - 결과: 성별마다 raw 최저/중앙/최고, 최종 점수 천분위표(0~1000)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const Y = require('../config.js');

const N = parseInt(process.argv[2] || '500000', 10);
// 사회경제 요인 0.65: 같은 요인 항목끼리 상관 0.65²+0.3²≈0.51 (가계금융복지조사 분위표로 추정한 소득–순자산 상관 0.56에 맞춤, 나이 효과 일부 제외)
const LOADING = { ses: 0.65, looks: 0.35, life: 0.35 };
const G_LOAD = 0.3; // 모든 항목에 공통으로 걸리는 일반 요인 (좋은 조건끼리 함께 나타나는 경향)
const PARENT_IDS = ['parentAsset', 'parentCare'];
const AGE_SHARE = [['20-24', 10], ['25-29', 25], ['30-34', 30], ['35-39', 20], ['40-44', 10], ['45-49', 5]];
const MIN_P = { income: 0.01, assets: 0.002, parentAsset: 0.05 };
// 부채: 대출 없는 가구 비율(2025 가계금융복지조사 39세 이하 부채 보유율 64.9% → 미보유 약 35%), 카드론 등 보유 약 2.5%
const DEBT_FREE = 0.35, CARD_SHARE = 0.025;

let seed = 20261201;
function rand() {
  seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}
function randn() { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); }

function drawAge() {
  let r = rand() * 100;
  for (const [b, s] of AGE_SHARE) { if (r < s) { const lo = +b.split('-')[0]; return lo + Math.floor(rand() * 5); } r -= s; }
  return 31;
}

function bounds(sex) {
  let min = 0, max = 0;
  for (const q of Y.QUESTIONS) {
    const w = q.weight[sex];
    let lo, hi;
    if (q.type === 'choice') { const ps = Y.optionsOf(q, sex).map(o => q.kind === 'score' ? o.s : o.p); lo = Math.min(...ps); hi = Math.max(...ps); }
    else if (q.id === 'debts') { lo = 0.012; hi = 1; }
    else if (q.id === 'age') { lo = Math.min(Y.ageScore(sex, 20), Y.ageScore(sex, 49)); hi = 1; }
    else if (q.id === 'weight') { lo = 0.02; hi = 1; }
    else { lo = MIN_P[q.id] || 0; hi = 1; if (q.zmap) lo = Y.zmap(lo); }
    min += w * lo; max += w * hi;
  }
  return { min, max };
}

function simulate(sex) {
  const raws = new Float64Array(N);
  const bmi = Y.BMI_DIST[sex];
  for (let n = 0; n < N; n++) {
    const z = { ses: randn(), looks: randn(), life: randn() }, zg = randn();
    const age = drawAge();
    let raw = 0;
    for (const q of Y.QUESTIONS) {
      const w = q.weight[sex];
      let v;
      if (q.id === 'age') v = Y.ageScore(sex, age);
      else {
        let lam = q.latent ? LOADING[q.latent] : 0;
        if (PARENT_IDS.includes(q.id)) lam = 0.45;
        const zz = lam * (q.latent ? z[q.latent] : 0) + G_LOAD * zg + Math.sqrt(1 - lam * lam - G_LOAD * G_LOAD) * randn();
        const u = Y.normCdf(zz);
        if (q.id === 'weight') v = Y.bmiScore(sex, bmi.mean - bmi.sd * zz * 0.999);
        else if (q.id === 'debts') {
          // u가 클수록 건전: 상위 35%는 무대출, 나머지는 DSR 로그정규(중앙 0.22)
          if (u > 1 - DEBT_FREE) v = 1;
          else { const dsr = 0.22 * Math.exp(-0.75 * zz); v = Y.interp([[0, 1], [0.2, 0.95], [0.4, 0.6], [0.7, 0.25], [1, 0.08], [2, 0.02]], dsr, false); if (rand() < CARD_SHARE / (1 - DEBT_FREE)) v *= 0.6; }
        }
        else if (q.type === 'choice') {
          const os = Y.optionsOf(q, sex);
          if (q.kind === 'score') { const so = os.slice().sort((x, y) => x.s - y.s); const tot = so.reduce((a, o) => a + o.share, 0); let c = 0, pick = so.at(-1); for (const o of so) { c += o.share / tot; if (u < c) { pick = o; break; } } v = pick.s; }
          else { const o = os.find(o => u < o.hi) || os.at(-1); v = o.p; }
        }
        else { v = Math.max(MIN_P[q.id] || 0, u); if (q.zmap) v = Y.zmap(v); }
      }
      raw += w * v;
    }
    raws[n] = raw;
  }
  raws.sort();
  const b = bounds(sex);
  const median = raws[Math.floor(N / 2)];
  const calib = { [sex]: { min: b.min, max: b.max, median } };
  const quantiles = [];
  const at = p => +Y.toFinal(raws[Math.min(N - 1, Math.floor(p * (N - 1)))], sex, calib).toFixed(2);
  for (let i = 0; i <= 1000; i++) quantiles.push(at(i / 1000));
  const tail = []; // 상위 1% 안쪽을 0.01% 단위로 (p = 0.9900 … 0.9999)
  for (let i = 0; i < 100; i++) tail.push(at(0.99 + i / 10000));
  return { min: +b.min.toFixed(3), max: +b.max.toFixed(3), median: +median.toFixed(3), quantiles, tail };
}

const out = { generated: new Date().toISOString().slice(0, 10), samples: N, male: simulate('male'), female: simulate('female') };
const file = path.join(__dirname, '..', 'calibration.js');
fs.writeFileSync(file, '/* tools/calibrate.js 가 생성한 파일 — 직접 고치지 마세요 */\nwindow.YS_CALIB = ' + JSON.stringify(out) + ';\n');

for (const sex of ['male', 'female']) {
  const c = out[sex], q = c.quantiles, calib = { [sex]: c };
  console.log(`[${sex}] raw min ${c.min} / median ${c.median} / max ${c.max}`);
  console.log(`  분위 점수: p1 ${q[10]} p10 ${q[100]} p25 ${q[250]} p50 ${q[500]} p75 ${q[750]} p90 ${q[900]} p95 ${q[950]} p99 ${q[990]} p99.9 ${q[999]}`);
  console.log('  등급 경계:', Y.GRADES.slice(0, -1).map(g => `${g.g}≥${g.top < 1 ? c.tail[100 - g.top * 100] : q[1000 - g.top * 10]}`).join(' '));
  console.log('  검증 50점→상위', Y.topPercent(50, sex, calib).toFixed(1) + '%');
}
console.log('wrote', file);
