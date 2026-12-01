#!/usr/bin/env node
/* 가상 인구 몬테카를로 시뮬레이션 → 점수 보정값(calibration.js) 생성
 * 사용: node tools/calibrate.js [표본수]
 * - 항목 간 상관: 가우시안 코퓰라 (사회경제 요인 ses, 외모 요인 looks, 생활습관 요인 life)
 * - 결과: 성별마다 raw 점수 최저/중앙/최고, 최종 점수 백분위표(0~100)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const YS = require('../config.js');

const N = parseInt(process.argv[2] || '200000', 10);
const LOADING = { ses: 0.6, looks: 0.35, life: 0.35 };

// 재현 가능한 난수 (mulberry32) + Box-Muller
let seed = 20261201;
function rand() {
  seed |= 0; seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}
function randn() {
  let u = 0; while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

function pickByShare(opts, u) {
  const total = opts.reduce((a, o) => a + o.share, 0);
  let cum = 0; // 아래(마지막)부터 누적
  for (let i = opts.length - 1; i >= 0; i--) {
    cum += opts[i].share / total;
    if (u < cum) return opts[i];
  }
  return opts[0];
}
function pickByRange(opts, u) {
  const ranged = opts.filter(o => o.range);
  for (const o of ranged) if (u >= o.lo && u < o.hi) return o;
  // 경계 밖이면 가장 가까운 끝
  return u >= 0.5 ? ranged[0] : ranged[ranged.length - 1];
}

function simulate(sex) {
  const ageQ = YS.QUESTIONS.find(q => q.id === 'age');
  const ageOpts = ageQ.options[sex];
  const optCache = {};
  for (const b of YS.AGE_BANDS) for (const q of YS.QUESTIONS) if (q.dynamic) optCache[q.id + b] = YS.getOptions(q, sex, b);

  const raws = new Float64Array(N);
  for (let n = 0; n < N; n++) {
    const z = { ses: randn(), looks: randn(), life: randn() };
    const ageOpt = pickByShare(ageOpts, rand());
    const band = ageOpt.band;
    let raw = 0;
    for (const q of YS.QUESTIONS) {
      const w = q.weight[sex];
      let opt;
      if (q.id === 'age') opt = ageOpt;
      else {
        const lam = q.latent ? LOADING[q.latent] : 0;
        const u = YS.normCdf(lam * z[q.latent || 'ses'] * (q.latent ? 1 : 0) + Math.sqrt(1 - lam * lam) * randn());
        if (q.dynamic) opt = pickByRange(optCache[q.id + band], u);
        else opt = pickByShare(YS.getOptions(q, sex), u);
      }
      raw += w * YS.valueOf(q, sex, opt);
    }
    raws[n] = raw;
  }
  raws.sort();
  const b = YS.rawBounds(sex);
  const median = raws[Math.floor(N / 2)];
  const calib = { [sex]: { min: b.min, max: b.max, median } };
  const quantiles = [];
  for (let i = 0; i <= 100; i++) {
    const idx = Math.min(N - 1, Math.floor(i / 100 * (N - 1)));
    quantiles.push(+YS.toFinal(raws[idx], sex, calib).toFixed(2));
  }
  let mean = 0; for (const r of raws) mean += r; mean /= N;
  return { min: +b.min.toFixed(3), max: +b.max.toFixed(3), median: +median.toFixed(3), meanRaw: +mean.toFixed(3), quantiles };
}

const out = { generated: new Date().toISOString().slice(0, 10), samples: N, male: simulate('male'), female: simulate('female') };
const file = path.join(__dirname, '..', 'calibration.js');
fs.writeFileSync(file, '/* tools/calibrate.js 가 생성한 파일 — 직접 고치지 마세요 */\nwindow.YS_CALIB = ' + JSON.stringify(out) + ';\n');

for (const sex of ['male', 'female']) {
  const c = out[sex];
  const q = c.quantiles;
  console.log(`[${sex}] raw min ${c.min} / median ${c.median} / mean ${c.meanRaw} / max ${c.max}`);
  console.log(`  최종점수 분위: p1 ${q[1]} p10 ${q[10]} p25 ${q[25]} p50 ${q[50]} p75 ${q[75]} p90 ${q[90]} p95 ${q[95]} p99 ${q[99]}`);
  const calib = { [sex]: c };
  console.log('  등급 경계(최종점수):', YS.GRADES.slice(0, -1).map(g => `${g.g}≥${q[100 - g.top]}`).join(' '));
  console.log('  검증 50점→상위', YS.topPercent(50, sex, calib).toFixed(1) + '%', '| 80점→상위', YS.topPercent(80, sex, calib).toFixed(1) + '%');
}
console.log('wrote', file);
