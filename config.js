/* yourscore 문항·배점·통계 설정 (브라우저와 tools/calibrate.js에서 함께 사용)
 * 근거: data/stats-2025.md
 * 원리: 각 문항의 선택지를 "같은 성별(필요하면 같은 나이대)에서의 백분위 p(0~1)"로 바꾸고,
 *       항목 점수 = 가중치 × p. 나이와 여성 체지방은 백분위 대신 선호·건강 점수 s를 씀.
 */
(function (root) {
  'use strict';

  // ---------- 수학 유틸 ----------
  function erf(x) { // Abramowitz-Stegun 7.1.26
    const s = Math.sign(x); x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  }
  const normCdf = z => 0.5 * (1 + erf(z / Math.SQRT2));

  // ---------- 통계 원자료 ----------
  const AGE_BANDS = ['20-24', '25-29', '30-34', '35-39', '40-44', '45-49'];

  // 국가데이터처 2024 임금근로일자리 소득 표 8 (만원/월) [평균, 중위]
  const INCOME = {
    male:   { '20-24': [214, 222], '25-29': [315, 296], '30-34': [389, 353], '35-39': [471, 410], '40-44': [529, 461], '45-49': [559, 479] },
    female: { '20-24': [187, 205], '25-29': [290, 272], '30-34': [339, 306], '35-39': [371, 311], '40-44': [369, 290], '45-49': [357, 266] }
  };
  function incomeCdfAnnual(sex, band, annualManwon) {
    if (annualManwon <= 0) return 0;
    if (!isFinite(annualManwon)) return 1;
    const [mean, med] = INCOME[sex][band];
    const sigma = Math.max(0.35, Math.sqrt(2 * Math.log(Math.max(mean / med, 1))));
    return normCdf(Math.log(annualManwon / 12 / med) / sigma);
  }

  // 키 (cm) — 8차 인체치수조사 기반 보간, 표준편차 가정
  const HEIGHT = {
    male:   { sd: 5.8, mean: { '20-24': 174.5, '25-29': 174.2, '30-34': 173.8, '35-39': 173.3, '40-44': 172.7, '45-49': 172.0 } },
    female: { sd: 5.2, mean: { '20-24': 161.3, '25-29': 161.0, '30-34': 160.6, '35-39': 160.2, '40-44': 159.7, '45-49': 159.0 } }
  };
  function heightCdf(sex, band, cm) {
    if (!isFinite(cm)) return cm > 0 ? 1 : 0;
    const h = HEIGHT[sex];
    return normCdf((cm - h.mean[band]) / h.sd);
  }

  // ---------- 선택지 정의 헬퍼 ----------
  // 선택지는 화면에 표시되는 순서(좋은 것 → 나쁜 것)로 적는다.
  // share: 해당 선택지가 인구에서 차지하는 비율 → 아래쪽부터 누적해 중간 백분위 p 계산
  function byShare(opts) {
    const total = opts.reduce((a, o) => a + o.share, 0);
    let cum = 0;
    for (let i = opts.length - 1; i >= 0; i--) {
      const sh = opts[i].share / total;
      opts[i].p = cum + sh / 2;
      opts[i].lo = cum; opts[i].hi = cum + sh;
      cum += sh;
    }
    return opts;
  }
  // 구간 경계(lo, hi)와 누적분포함수로 p 계산 (동적: 성별·나이대에 따라 다름)
  function byRange(opts, cdfFn) {
    return function (sex, band) {
      return opts.map(o => {
        if (o.fixedP != null) return Object.assign({}, o, { p: o.fixedP, lo: o.fixedP, hi: o.fixedP });
        const lo = cdfFn(sex, band, o.range[0]);
        const hi = cdfFn(sex, band, o.range[1]);
        return Object.assign({}, o, { p: (lo + hi) / 2, lo, hi });
      });
    };
  }

  // ---------- 문항 ----------
  const INCOME_OPTS = [
    { label: '5억 이상', range: [50000, Infinity] },
    { label: '2억 ~ 5억', range: [20000, 50000] },
    { label: '1억 5천 ~ 2억', range: [15000, 20000] },
    { label: '1억 ~ 1억 5천', range: [10000, 15000] },
    { label: '8천 ~ 1억', range: [8000, 10000] },
    { label: '6천 ~ 8천', range: [6000, 8000] },
    { label: '5천 ~ 6천', range: [5000, 6000] },
    { label: '4천 ~ 5천', range: [4000, 5000] },
    { label: '3천 ~ 4천', range: [3000, 4000] },
    { label: '2천 ~ 3천', range: [2000, 3000] },
    { label: '2천 미만', range: [1, 2000] },
    { label: '소득 없음', fixedP: 0.02 }
  ];

  const HEIGHT_OPTS = {
    male: [
      { label: '185cm 이상', range: [184.5, Infinity] },
      { label: '180 ~ 184cm', range: [179.5, 184.5] },
      { label: '175 ~ 179cm', range: [174.5, 179.5] },
      { label: '170 ~ 174cm', range: [169.5, 174.5] },
      { label: '165 ~ 169cm', range: [164.5, 169.5] },
      { label: '165cm 미만', range: [-Infinity, 164.5] }
    ],
    female: [
      { label: '170cm 이상', range: [169.5, Infinity] },
      { label: '165 ~ 169cm', range: [164.5, 169.5] },
      { label: '160 ~ 164cm', range: [159.5, 164.5] },
      { label: '155 ~ 159cm', range: [154.5, 159.5] },
      { label: '150 ~ 154cm', range: [149.5, 154.5] },
      { label: '150cm 미만', range: [-Infinity, 149.5] }
    ]
  };

  // 남성 골격근 비율: N(43.5, 3.6)
  const muscle = (lo, hi) => normCdf((hi - 43.5) / 3.6) - normCdf((lo - 43.5) / 3.6);
  // 여성 체지방률: N(29.6, 5.9)
  const fat = (lo, hi) => normCdf((hi - 29.6) / 5.9) - normCdf((lo - 29.6) / 5.9);

  const QUESTIONS = [
    {
      id: 'age', group: '나이', title: '나이가 어떻게 되세요?', hint: '만 나이 기준',
      weight: { male: 10, female: 13 }, kind: 'score',
      // 평균 초혼연령(남 33.9, 여 31.6세) 전후를 기준으로 한 선호 점수 s
      options: {
        male: [
          { label: '20 ~ 24세', band: '20-24', s: 0.80, share: 10 },
          { label: '25 ~ 29세', band: '25-29', s: 1.00, share: 25 },
          { label: '30 ~ 34세', band: '30-34', s: 0.85, share: 30 },
          { label: '35 ~ 39세', band: '35-39', s: 0.55, share: 20 },
          { label: '40 ~ 44세', band: '40-44', s: 0.30, share: 10 },
          { label: '45 ~ 49세', band: '45-49', s: 0.10, share: 5 }
        ],
        female: [
          { label: '20 ~ 24세', band: '20-24', s: 0.90, share: 10 },
          { label: '25 ~ 29세', band: '25-29', s: 1.00, share: 28 },
          { label: '30 ~ 34세', band: '30-34', s: 0.75, share: 30 },
          { label: '35 ~ 39세', band: '35-39', s: 0.45, share: 18 },
          { label: '40 ~ 44세', band: '40-44', s: 0.20, share: 9 },
          { label: '45 ~ 49세', band: '45-49', s: 0.08, share: 5 }
        ]
      }
    },
    {
      id: 'income', group: '소득', title: '세전 연소득은요?', hint: '근로·사업소득 합계, 같은 성별·나이대와 비교해요',
      weight: { male: 25, female: 15 }, kind: 'percentile', dynamic: true, latent: 'ses',
      optionsFn: byRange(INCOME_OPTS, incomeCdfAnnual)
    },
    {
      id: 'education', group: '학력', title: '최종 학력은요?', hint: '석·박사는 한 단계 위를 골라주세요',
      weight: { male: 10, female: 10 }, kind: 'percentile', latent: 'ses',
      options: byShare([
        { label: '최상위권', sub: 'SKY · 의치한약수 · KAIST · POSTECH', share: 3 },
        { label: '수도권 주요대', sub: '서성한 · 중경외시 · 건동홍 등', share: 12 },
        { label: '4년제 대학', sub: '그 외 4년제', share: 34 },
        { label: '전문대', sub: '2·3년제', share: 22 },
        { label: '고졸 이하', share: 29 }
      ])
    },
    {
      id: 'job', group: '직업', title: '지금 하는 일은요?', hint: '고용 안정성 기준',
      weight: { male: 10, female: 10 }, kind: 'percentile', latent: 'ses',
      options: byShare([
        { label: '전문직', sub: '의사 · 변호사 · 회계사 · 판검사 등', share: 5 },
        { label: '공무원 · 교사 · 공기업', sub: '군인 · 공공기관 포함', share: 9 },
        { label: '대기업 · 중견기업', sub: '정규직', share: 16 },
        { label: '중소기업 · 자영업', sub: '프리랜서 포함', share: 38 },
        { label: '비정규직', sub: '계약직 · 아르바이트', share: 20 },
        { label: '무직 · 구직 중', share: 12 }
      ])
    },
    {
      id: 'height', group: '외모', title: '키는요?', hint: '같은 성별·나이대 평균과 비교해요',
      weight: { male: 6, female: 4 }, kind: 'percentile', dynamic: true, latent: 'looks',
      optionsFn: function (sex, band) { return byRange(HEIGHT_OPTS[sex], heightCdf)(sex, band); }
    },
    {
      id: 'face', group: '외모', title: '얼굴에 대해 주변에서 듣는 말은?', hint: '솔직하게!',
      weight: { male: 10, female: 15 }, kind: 'percentile', latent: 'looks',
      options: {
        male: byShare([
          { label: '잘생겼다는 말을 자주 듣는다', share: 8 },
          { label: '훈훈하다는 말을 가끔 듣는다', share: 22 },
          { label: '평범하다', share: 45 },
          { label: '외모 얘기는 잘 안 나온다', share: 20 },
          { label: '"외모가 전부는 아니잖아"를 들어봤다', share: 5 }
        ]),
        female: byShare([
          { label: '예쁘다는 말을 자주 듣는다', share: 8 },
          { label: '예쁘다는 말을 가끔 듣는다', share: 22 },
          { label: '평범하다', share: 45 },
          { label: '외모 얘기는 잘 안 나온다', share: 20 },
          { label: '"외모가 전부는 아니잖아"를 들어봤다', share: 5 }
        ])
      }
    },
    {
      id: 'body', group: '몸매', title: '체형은 어떤 편인가요?', hint: '인바디 수치를 알면 괄호 안 기준으로',
      weight: { male: 7, female: 8 }, latent: 'looks',
      kindBySex: { male: 'percentile', female: 'score' },
      options: {
        // 골격근 비율 N(43.5, 3.6) 기준 백분위
        male: byShare([
          { label: '탄탄한 근육형', sub: '골격근 50% 이상', share: muscle(50, 99) },
          { label: '운동한 티가 난다', sub: '골격근 47 ~ 49%', share: muscle(47, 50) },
          { label: '보통보다 좋은 편', sub: '골격근 44 ~ 46%', share: muscle(44, 47) },
          { label: '보통', sub: '골격근 41 ~ 43%', share: muscle(41, 44) },
          { label: '근육이 적은 편', sub: '골격근 38 ~ 40%', share: muscle(38, 41) },
          { label: '배가 나왔다 / 많이 말랐다', sub: '골격근 38% 미만', share: muscle(0, 38) }
        ]),
        // 체지방률 N(29.6, 5.9) 분포, 점수는 건강 범위(18~24%) 최고인 역U자
        female: [
          { label: '건강하고 탄탄한 편', sub: '체지방 18 ~ 24%', s: 1.00, share: fat(18, 25) },
          { label: '보통', sub: '체지방 25 ~ 29%', s: 0.70, share: fat(25, 30) },
          { label: '아주 마른 편', sub: '체지방 18% 미만', s: 0.60, share: fat(0, 18) },
          { label: '살짝 통통한 편', sub: '체지방 30 ~ 34%', s: 0.40, share: fat(30, 35) },
          { label: '통통한 편', sub: '체지방 35% 이상', s: 0.10, share: fat(35, 99) }
        ]
      }
    },
    {
      id: 'asset', group: '집안', title: '부모님 순자산은?', hint: '집값 포함, 대출 등 부채 제외 (2025 가계금융복지조사)',
      weight: { male: 9, female: 10 }, kind: 'percentile', latent: 'ses',
      options: byShare([
        { label: '11억 이상', sub: '상위 10%', share: 10 },
        { label: '7억 ~ 11억', sub: '상위 10 ~ 20%', share: 10 },
        { label: '4.6억 ~ 7억', sub: '상위 20 ~ 30%', share: 10 },
        { label: '2.4억 ~ 4.6억', sub: '상위 30 ~ 50%', share: 20 },
        { label: '1억 ~ 2.4억', sub: '하위 30 ~ 50%', share: 20 },
        { label: '5천 ~ 1억', sub: '하위 20 ~ 30%', share: 10 },
        { label: '5천 미만', sub: '하위 20%', share: 20 }
      ])
    },
    {
      id: 'personality', group: '성격', title: '성격에 대해 듣는 말은?',
      weight: { male: 8, female: 10 }, kind: 'percentile', latent: null,
      options: byShare([
        { label: '고맙다는 말을 자주 듣는다', share: 10 },
        { label: '성격 좋다는 말을 자주 듣는다', share: 25 },
        { label: '성격 좋다는 말을 가끔 듣는다', share: 45 },
        { label: '안 맞는다는 말을 가끔 듣는다', share: 15 },
        { label: '안 맞는다는 말을 자주 듣는다', share: 5 }
      ])
    },
    {
      id: 'smoke', group: '건강', title: '담배는요?', hint: '전자담배 포함',
      weight: { male: 2, female: 2 }, kind: 'percentile', latent: 'life',
      options: {
        male: byShare([{ label: '안 피운다', share: 71.5 }, { label: '피운다', share: 28.5 }]),
        female: byShare([{ label: '안 피운다', share: 95.8 }, { label: '피운다', share: 4.2 }])
      }
    },
    {
      id: 'exercise', group: '건강', title: '운동은 얼마나 하세요?',
      weight: { male: 2, female: 2 }, kind: 'percentile', latent: 'life',
      options: byShare([
        { label: '주 3회 이상', share: 25 },
        { label: '주 1 ~ 2회', share: 30 },
        { label: '거의 안 한다', share: 45 }
      ])
    },
    {
      id: 'drink', group: '건강', title: '술은요?',
      weight: { male: 1, female: 1 }, kind: 'percentile', latent: 'life',
      options: byShare([
        { label: '거의 안 마신다', share: 25 },
        { label: '한 달에 몇 번', share: 40 },
        { label: '일주일에 한 번 이상', share: 23 },
        { label: '자주, 많이 마신다', share: 12 }
      ])
    }
  ];

  const GROUPS = ['소득', '학력', '직업', '외모', '나이', '몸매', '집안', '성격', '건강'];

  // 등급: 동성 내 백분위(상위 %) 기준
  const GRADES = [
    { g: 'S', top: 1, name: '상위 1% 이내' },
    { g: 'A', top: 5, name: '상위 1~5%' },
    { g: 'B', top: 15, name: '상위 5~15%' },
    { g: 'C', top: 35, name: '상위 15~35%' },
    { g: 'D', top: 65, name: '상위 35~65%' },
    { g: 'E', top: 90, name: '상위 65~90%' },
    { g: 'F', top: 100, name: '하위 10%' }
  ];

  // 응답 → 항목별 정보
  function getOptions(q, sex, band) {
    if (q.dynamic) return q.optionsFn(sex, band || '30-34');
    return Array.isArray(q.options) ? q.options : q.options[sex];
  }
  function kindOf(q, sex) { return q.kindBySex ? q.kindBySex[sex] : q.kind; }
  function valueOf(q, sex, opt) { return kindOf(q, sex) === 'score' ? opt.s : opt.p; }

  // 이론상 최저/최고 raw 점수 (성별)
  function rawBounds(sex) {
    let min = 0, max = 0;
    for (const q of QUESTIONS) {
      const w = q.weight[sex];
      let vals = [];
      if (q.dynamic) { for (const b of AGE_BANDS) vals = vals.concat(getOptions(q, sex, b).map(o => valueOf(q, sex, o))); }
      else vals = getOptions(q, sex).map(o => valueOf(q, sex, o));
      min += w * Math.min.apply(null, vals);
      max += w * Math.max.apply(null, vals);
    }
    return { min, max };
  }

  // raw → 최종 점수(0~100). 중앙값을 50점에 맞추는 구간 선형 변환
  function toFinal(raw, sex, calib) {
    const c = calib[sex];
    let v;
    if (raw <= c.median) v = 50 * (raw - c.min) / (c.median - c.min);
    else v = 50 + 50 * (raw - c.median) / (c.max - c.median);
    return Math.max(0, Math.min(100, v));
  }
  // 최종 점수 → 상위 몇 %
  function topPercent(final, sex, calib) {
    const q = calib[sex].quantiles; // q[i] = i 백분위 점수 (0..100)
    if (final <= q[0]) return 100;
    if (final >= q[100]) return 0.5;
    let i = 0; while (i < 100 && q[i + 1] <= final) i++;
    const frac = q[i + 1] > q[i] ? (final - q[i]) / (q[i + 1] - q[i]) : 0;
    const pct = i + frac; // 하위 pct%
    return Math.max(0.5, 100 - pct);
  }
  function gradeOf(top) { return GRADES.find(g => top <= g.top) || GRADES[GRADES.length - 1]; }

  const api = {
    AGE_BANDS, INCOME, HEIGHT, QUESTIONS, GROUPS, GRADES,
    normCdf, incomeCdfAnnual, heightCdf, getOptions, kindOf, valueOf, rawBounds, toFinal, topPercent, gradeOf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.YS = api;
})(typeof window !== 'undefined' ? window : this);
