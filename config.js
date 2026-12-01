/* yourscore v2 문항·배점·통계 모델 (브라우저와 tools/calibrate.js에서 함께 사용)
 * 근거: data/stats-2025.md
 * 원리: 각 문항 응답을 "비교 집단 안에서의 백분위 p(0~1)"로 바꾸고 항목 점수 = 가중치 × p.
 *       나이·BMI는 백분위 대신 선호·건강 점수 s(0~1)를 씀.
 *       백분위를 그대로 점수로 쓰기 때문에 상위 1%와 상위 10%의 점수 차이는 크지 않음 (극단값이 점수를 지배하지 않음).
 */
(function (root) {
  'use strict';

  // ---------- 수학 유틸 ----------
  function erf(x) {
    const s = Math.sign(x); x = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * x);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  }
  const normCdf = z => 0.5 * (1 + erf(z / Math.SQRT2));
  const clamp01 = v => Math.max(0, Math.min(1, v));
  // (x, y) 점들 사이 선형 보간. logX=true면 x를 로그 축으로 보간
  function interp(points, x, logX) {
    if (x <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i];
      if (x <= x1) {
        const [x0, y0] = points[i - 1];
        const t = logX ? (Math.log(x) - Math.log(x0)) / (Math.log(x1) - Math.log(x0)) : (x - x0) / (x1 - x0);
        return y0 + t * (y1 - y0);
      }
    }
    return points[points.length - 1][1];
  }

  // ---------- 나이대 ----------
  const AGE_BANDS = ['20-24', '25-29', '30-34', '35-39', '40-44', '45-49'];
  function bandOf(age) {
    const a = Math.max(20, Math.min(49, Math.floor(age)));
    return AGE_BANDS[Math.floor((a - 20) / 5)];
  }
  const bandLabel = b => b.replace('-', '~') + '세';

  // ---------- 1. 소득 ----------
  // 국가데이터처 「2024 임금근로일자리 소득」 표 7 연령별 소득구간 분포(%) — 월 소득(만원) 구간
  const INCOME_BOUNDS = [85, 150, 250, 350, 450, 550, 650, 800, 1000];
  const INCOME_AGE_SHARES = {
    '20-24': [25.2, 12.0, 29.4, 23.9, 6.2, 1.7, 0.8, 0.5, 0.1, 0.1],
    '25-29': [7.4, 4.9, 24.2, 34.8, 16.2, 6.1, 3.0, 2.4, 0.8, 0.3],
    '30-34': [5.4, 4.0, 16.4, 29.0, 20.9, 11.1, 5.1, 4.2, 2.5, 1.3],
    '35-39': [5.7, 4.7, 14.6, 20.9, 17.9, 13.5, 7.8, 6.3, 4.5, 4.1],
    '40-44': [6.5, 5.7, 15.7, 16.6, 13.4, 12.4, 10.0, 8.1, 5.4, 6.3],
    '45-49': [7.4, 6.8, 17.9, 15.8, 10.7, 9.3, 8.9, 9.9, 5.6, 7.7]
  };
  // 표 7·8 중위소득(만원/월): 연령 전체, 남, 여
  const INCOME_MEDIAN = {
    '20-24': { all: 210, male: 222, female: 205 },
    '25-29': { all: 284, male: 296, female: 272 },
    '30-34': { all: 333, male: 353, female: 306 },
    '35-39': { all: 372, male: 410, female: 311 },
    '40-44': { all: 389, male: 461, female: 290 },
    '45-49': { all: 368, male: 479, female: 266 }
  };
  // 국세청 「근로소득 천분위」 2024년 귀속 (2,107만 명 전수): 연 총급여(만원) → 상위 비율
  const NTS_TAIL = [[11553, 0.05], [13894, 0.03], [15971, 0.02], [18596, 0.01], [25875, 0.005], [39170, 0.002], [60000, 0.001]];
  const NTS_ALPHA = 2.17; // 0.1% 이상은 파레토 꼬리 (상위 0.1% 평균 약 10억과 일치)
  function ntsTop(annual) { // 전체 근로자 중 상위 비율 (연 1.15억 이상 구간)
    if (annual <= NTS_TAIL[0][0]) return NTS_TAIL[0][1];
    const last = NTS_TAIL[NTS_TAIL.length - 1];
    if (annual >= last[0]) return last[1] * Math.pow(annual / last[0], -NTS_ALPHA);
    return Math.exp(interp(NTS_TAIL.map(([x, y]) => [x, Math.log(y)]), annual, true));
  }
  // 성·연령 집단 안에서의 누적분포 F(연소득). 월 85만원 미만 단시간 일자리는 비교 대상에서 제외
  function incomeCdf(sex, band, annual) {
    if (annual <= 0) return 0;
    const shares = INCOME_AGE_SHARES[band];
    const r = INCOME_MEDIAN[band][sex] / INCOME_MEDIAN[band].all; // 성별 보정: 분포를 중위소득 비율만큼 이동
    const m = annual / 12 / r; // 연령 전체 분포 기준 월소득으로 환산
    const base = 100 - shares[0];
    const pts = [[INCOME_BOUNDS[0], 0]];
    let cum = 0;
    for (let i = 1; i < INCOME_BOUNDS.length; i++) { cum += shares[i]; pts.push([INCOME_BOUNDS[i], cum / base]); }
    const tailMass = shares[shares.length - 1] / base;
    if (m < INCOME_BOUNDS[0]) return 0.01 * m / INCOME_BOUNDS[0];
    if (m <= 1000) return interp(pts, m, true);
    // 월 1,000만원 초과: 국세청 전수 자료의 꼬리 모양을 그대로 사용
    const top = tailMass * ntsTop(m * 12) / ntsTop(12000);
    return 1 - top;
  }
  const incomeMedianAnnual = (sex, band) => INCOME_MEDIAN[band][sex] * 12;

  // ---------- 2. 본인 순자산 (가계금융복지조사 2025 공식 분포 + 연령 보정) ----------
  // 전국 가구 순자산 분위 경계(통계표 12) + 상위 5%·1%(마이크로데이터 집계) + 상위 0.1%(NH투자증권 100세시대연구소)
  const NW_ALL = [[0.03, 0], [0.10, 1210], [0.20, 5108], [0.30, 10296], [0.40, 16472], [0.50, 23860], [0.60, 33050], [0.70, 46180], [0.80, 69380], [0.90, 110020], [0.95, 162100], [0.99, 348300], [0.999, 971000]];
  // 나이대별 앵커: 중앙값(통계표 1~10 가구주 연령대별: 29세 이하 5,000 / 30대 1억 5,585 / 40대 2억 8,384를 5세 단위로 보간),
  // 상위 1%·0.1% 기준선(NH투자증권: 39세 이하 13.1억·33.2억, 40대 32억·63.1억), 순자산 마이너스 비율(전체 약 3%, 청년층 가산)
  const NW_AGE = {
    '20-24': { med: 2500, top1: 30000, top01: 80000, neg: 0.06, floor: -5000 },
    '25-29': { med: 6000, top1: 60000, top01: 160000, neg: 0.05, floor: -8000 },
    '30-34': { med: 12000, top1: 100000, top01: 250000, neg: 0.04, floor: -10000 },
    '35-39': { med: 19500, top1: 160000, top01: 400000, neg: 0.035, floor: -12000 },
    '40-44': { med: 26000, top1: 280000, top01: 560000, neg: 0.03, floor: -15000 },
    '45-49': { med: 31000, top1: 360000, top01: 700000, neg: 0.03, floor: -15000 }
  };
  function qAll(p) { // 전국 분위함수 (p ≥ 0.03)
    if (p >= 0.999) return 971000 * Math.pow((1 - p) / 0.001, -1 / 1.5);
    for (let i = 1; i < NW_ALL.length; i++) {
      const [p1, v1] = NW_ALL[i];
      if (p <= p1) {
        const [p0, v0] = NW_ALL[i - 1];
        const t = (p - p0) / (p1 - p0);
        return v0 <= 0 ? v0 + t * (v1 - v0) : Math.exp(Math.log(v0) + t * (Math.log(v1) - Math.log(v0)));
      }
    }
    return 971000;
  }
  const NW_TABLE = {};
  function nwTable(band) {
    if (NW_TABLE[band]) return NW_TABLE[band];
    const a = NW_AGE[band];
    const kMed = a.med / 23860, kTop1 = a.top1 / 348300, kTop01 = a.top01 / 971000;
    const k = p => {
      if (p <= 0.5) return kMed;
      if (p <= 0.99) return Math.exp(Math.log(kMed) + (p - 0.5) / 0.49 * (Math.log(kTop1) - Math.log(kMed)));
      if (p <= 0.999) return Math.exp(Math.log(kTop1) + (p - 0.99) / 0.009 * (Math.log(kTop01) - Math.log(kTop1)));
      return kTop01;
    };
    const rows = [[0, a.floor]];
    const grid = [];
    for (let i = 1; i <= 200; i++) grid.push(i / 200);
    [0.995, 0.999, 0.9995, 0.9999].forEach(g => grid.push(g));
    grid.sort((x, y) => x - y);
    for (const p of grid) {
      if (p >= 1) continue;
      let v;
      if (p < a.neg) v = a.floor * (a.neg - p) / a.neg;
      else { const pp = 0.03 + (p - a.neg) * 0.97 / (1 - a.neg); v = qAll(pp) * k(pp); }
      if (v <= rows[rows.length - 1][1]) v = rows[rows.length - 1][1] + 1;
      rows.push([p, v]);
    }
    return (NW_TABLE[band] = rows);
  }
  function netWorthCdf(sex, band, manwon) {
    const t = nwTable(band);
    if (manwon <= t[0][1]) return 0.002;
    const last = t[t.length - 1];
    if (manwon >= last[1]) return Math.min(0.99995, 1 - (1 - last[0]) * Math.pow(manwon / last[1], -1.5));
    for (let i = 1; i < t.length; i++) if (manwon <= t[i][1]) {
      const [p0, v0] = t[i - 1], [p1, v1] = t[i];
      return p0 + (p1 - p0) * (manwon - v0) / (v1 - v0);
    }
    return last[0];
  }
  const netWorthMedian = band => NW_AGE[band].med;

  // 자산·부채 합계
  // 대출은 {total: 총액(만원), high: 카드론·현금서비스·2금융권 보유 여부}
  const debtTotal = d => (d && d.total > 0 ? d.total : 0);
  const assetTotal = ans => (ans.assets > 0 ? ans.assets : 0);
  const netWorthOf = ans => assetTotal(ans) - debtTotal(ans.debts);

  // 부채 건전성: 연 원리금 추정 ÷ 연소득 (DSR). 금융위원회 DSR 산정 방식을 단순화
  //  대출 종류별 연 원리금 비율(담보·전세 6%, 신용 22%, 카드론 45%)을 30대 가구의 대출 구성
  //  (담보대출 보유 50%·신용대출 26%, 2025 가계금융복지조사)으로 가중평균 → 총액의 8.4%/년.
  //  고금리 대출이 있으면 총액의 13%/년으로 계산
  const DSR_RATE = { base: 0.084, high: 0.13 };
  function dsrOf(debts, income) {
    const annual = debtTotal(debts) * (debts && debts.high ? DSR_RATE.high : DSR_RATE.base);
    if (annual <= 0) return 0;
    return income > 0 ? annual / income : 2;
  }
  const DSR_SCORE = [[0, 1], [0.2, 0.95], [0.4, 0.6], [0.7, 0.25], [1, 0.08], [2, 0.02]];
  function debtScore(debts, income) {
    let s = interp(DSR_SCORE, dsrOf(debts, income), false);
    if (debts && debts.high && debtTotal(debts) > 0) s *= 0.6; // 카드론·2금융권 보유는 가구의 2~4%만 해당하는 위험 신호
    return s;
  }
  function dsrLabel(d) { return d <= 0 ? '대출 없음' : d < 0.2 ? '여유' : d < 0.4 ? '건전' : d < 0.7 ? '주의' : '위험'; }

  // ---------- 3. 부모 자산 (가구 순자산 분위 경계, 2025 가계금융복지조사) ----------
  const PARENT_ASSET_PTS = [[0, 0.05], [1210, 0.10], [5108, 0.20], [10296, 0.30], [16472, 0.40], [23860, 0.50], [33050, 0.60], [46180, 0.70], [69380, 0.80], [110020, 0.90], [162100, 0.95], [348300, 0.99]];
  function parentAssetCdf(manwon) {
    if (manwon <= 0) return 0.05;
    if (manwon < 1210) return 0.05 + 0.05 * manwon / 1210;
    if (manwon >= 348300) return Math.min(0.999, 1 - 0.01 * Math.pow(manwon / 348300, -1.5));
    return interp(PARENT_ASSET_PTS.slice(1), manwon, true);
  }

  // ---------- 4. 키 ----------
  const HEIGHT = {
    male: { sd: 5.8, mean: { '20-24': 174.6, '25-29': 174.3, '30-34': 173.8, '35-39': 173.3, '40-44': 172.7, '45-49': 172.1 } },
    female: { sd: 5.3, mean: { '20-24': 161.4, '25-29': 161.1, '30-34': 160.7, '35-39': 160.3, '40-44': 159.8, '45-49': 159.2 } }
  };
  const heightCdf = (sex, band, cm) => normCdf((cm - HEIGHT[sex].mean[band]) / HEIGHT[sex].sd);

  // ---------- 5. BMI ----------
  // 2024 국민건강영양조사 비만율(BMI≥25) 남 48.8% / 여 26.2%와 맞도록 정규분포 근사
  const BMI_DIST = { male: { mean: 24.9, sd: 3.6 }, female: { mean: 22.6, sd: 3.7 } };
  // 건강 점수: 대한비만학회 기준 정상(18.5~22.9) 최고
  const BMI_SCORE = {
    male: [[15, 0.25], [17, 0.45], [18.5, 0.75], [20, 1], [22.9, 1], [24.9, 0.75], [27, 0.45], [30, 0.25], [35, 0.08], [45, 0.02]],
    female: [[15, 0.3], [17, 0.55], [18.5, 0.85], [19.5, 1], [22.5, 1], [24.9, 0.7], [27, 0.4], [30, 0.2], [35, 0.06], [45, 0.02]]
  };
  const bmiScore = (sex, bmi) => interp(BMI_SCORE[sex], bmi, false);
  function bmiLabel(bmi) {
    if (bmi < 18.5) return '저체중';
    if (bmi < 23) return '정상';
    if (bmi < 25) return '비만 전단계';
    if (bmi < 30) return '1단계 비만';
    if (bmi < 35) return '2단계 비만';
    return '3단계 비만';
  }

  // ---------- 6. 나이 선호 점수 ----------
  // 평균 초혼연령(2025: 남 33.9세, 여 31.6세)과 결혼정보업계 선호를 반영
  const AGE_SCORE = {
    male: [[20, 0.7], [26, 1], [31, 1], [35, 0.78], [40, 0.45], [45, 0.2], [49, 0.08]],
    female: [[20, 0.82], [25, 1], [30, 0.95], [34, 0.72], [38, 0.45], [42, 0.22], [49, 0.06]]
  };
  const ageScore = (sex, age) => interp(AGE_SCORE[sex], age, false);

  // ---------- 경제력 항목 점수 변환 ----------
  // 백분위 p를 표준정규 z로 바꾼 뒤 z ∈ [-2.5, 3.0]을 0~1로 선형 변환.
  // 중간(p=0.5)은 0.45, 상위 10%는 0.69, 상위 1%는 0.88, 상위 0.1%는 1.0 → 실제 분포처럼 꼬리로 갈수록 차이가 벌어짐
  function probit(p) { // Acklam 근사
    p = Math.min(1 - 1e-9, Math.max(1e-9, p));
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    const pl = 0.02425;
    if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    const q = p - 0.5, r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  const zmap = p => clamp01((probit(p) + 2.5) / 5.5);

  // ---------- 선택형 헬퍼 ----------
  // 선택지는 화면 순서(낮음 → 높음)로 적는다. share 누적으로 중간 백분위 p 계산
  function byShare(opts) {
    const total = opts.reduce((a, o) => a + o.share, 0);
    let cum = 0;
    opts.forEach(o => { const sh = o.share / total; o.lo = cum; o.p = cum + sh / 2; cum += sh; o.hi = cum; });
    return opts;
  }

  // ---------- 숫자 표시 ----------
  function won(manwon) {
    manwon = Math.round(manwon);
    if (manwon <= 0) return '0원';
    const eok = Math.floor(manwon / 10000), rest = manwon % 10000;
    if (eok && rest) return eok + '억 ' + rest.toLocaleString('ko-KR') + '만원';
    if (eok) return eok + '억원';
    return rest.toLocaleString('ko-KR') + '만원';
  }
  // 로그 슬라이더: 0~1000 위치 ↔ 값
  function logSlider(min, max) {
    return {
      toValue: pos => pos <= 0 ? 0 : Math.round(min * Math.pow(max / min, pos / 1000)),
      toPos: v => v <= 0 ? 0 : Math.max(1, Math.min(1000, Math.round(1000 * Math.log(v / min) / Math.log(max / min))))
    };
  }
  function roundNice(v) {
    if (v < 100) return Math.round(v / 10) * 10;
    if (v < 1000) return Math.round(v / 50) * 50;
    if (v < 10000) return Math.round(v / 100) * 100;
    if (v < 100000) return Math.round(v / 1000) * 1000;
    return Math.round(v / 10000) * 10000;
  }

  // ---------- 문항 ----------
  // type: 'slider' (숫자 입력), 'choice' (선택)
  // value(ctx, answer) → {v: 0~1 점수용 값, p: 백분위(있으면), label, note}
  const QUESTIONS = [
    {
      id: 'age', group: '나이', name: '나이', type: 'slider', title: '만 나이를 알려주세요',
      hint: '평균 초혼연령은 남 33.9세, 여 31.6세예요 (2025)',
      weight: { male: 7, female: 11 },
      slider: { min: 20, max: 49, step: 1, unit: '세', def: () => 31 },
      display: v => '만 ' + v + '세',
      value: (c, v) => ({ v: ageScore(c.sex, v), label: '만 ' + v + '세', note: '평균 초혼연령 ' + (c.sex === 'male' ? '남 33.9세' : '여 31.6세') + ' 기준 선호도' })
    },
    {
      id: 'income', group: '소득', name: '연소득', type: 'slider', title: '세전 연소득은 얼마인가요?',
      hint: '근로·사업·임대·금융소득을 모두 합친 금액. 같은 성별·나이대와 비교해요',
      weight: { male: 22, female: 14 }, latent: 'ses', zmap: true,
      slider: { log: [500, 100000], unit: '만원', def: c => roundNice(incomeMedianAnnual(c.sex, c.band)), zeroLabel: '소득 없음' },
      display: v => v <= 0 ? '소득 없음' : '연 ' + won(v),
      live: (c, v) => {
        const p = v <= 0 ? 0 : incomeCdf(c.sex, c.band, v);
        return c.bandLabel + ' ' + c.who + ' 중 <b>' + topText(p) + '</b> · 중위 ' + won(incomeMedianAnnual(c.sex, c.band));
      },
      value: (c, v) => {
        const p = v <= 0 ? 0.01 : incomeCdf(c.sex, c.band, v);
        return { v: zmap(p), p, label: v <= 0 ? '소득 없음' : '연 ' + won(v), note: c.bandLabel + ' ' + c.who + ' 직장인 중 ' + topText(p) + ' (중위 ' + won(incomeMedianAnnual(c.sex, c.band)) + ')' };
      }
    },
    {
      id: 'job', group: '직업', name: '직업', type: 'choice', kind: 'score', shuffle: true,
      title: '지금 어떤 일을 하고 있나요?', hint: '가장 가까운 것 하나. 육아휴직·병가 등 휴직 중이면 원래 직업을 골라주세요',
      // 점수는 순위가 아니라 고용 안정성(정규직 여부·해고 위험·소득 변동)만 반영. 소득은 연소득 문항에서 따로 평가
      weight: { male: 6, female: 6 }, latent: 'ses',
      options: [
        { g: '의료 · 전문 자격', label: '의사 · 치과의사 · 한의사', s: 1, share: 0.6 },
        { g: '의료 · 전문 자격', label: '변호사 · 회계사 · 세무사 · 변리사', s: 0.95, share: 0.6 },
        { g: '의료 · 전문 자격', label: '약사 · 수의사', s: 0.95, share: 0.3 },
        { g: '의료 · 전문 자격', label: '간호사', s: 0.85, share: 2 },
        { g: '의료 · 전문 자격', label: '의료기사 · 치료사', sub: '방사선 · 임상병리 · 물리 · 작업치료 등', s: 0.78, share: 1.5 },
        { g: '의료 · 전문 자격', label: '건축사 · 감정평가사 · 노무사 등 자격 전문직', s: 0.82, share: 0.5 },
        { g: '공공 · 교육', label: '공무원', sub: '행정 · 기술 · 연구직', s: 0.92, share: 3.5 },
        { g: '공공 · 교육', label: '교사 · 교수', s: 0.92, share: 2 },
        { g: '공공 · 교육', label: '경찰 · 소방 · 직업군인', s: 0.9, share: 1.5 },
        { g: '공공 · 교육', label: '공기업 · 공공기관', s: 0.9, share: 2 },
        { g: '공공 · 교육', label: '강사 · 학원 · 교육업', s: 0.5, share: 2 },
        { g: '회사', label: '대기업', s: 0.86, share: 5 },
        { g: '회사', label: '외국계 기업', s: 0.8, share: 1.5 },
        { g: '회사', label: '금융권', sub: '은행 · 증권 · 보험 · 카드', s: 0.85, share: 2.5 },
        { g: '회사', label: '중견기업', s: 0.72, share: 6 },
        { g: '회사', label: '중소기업', s: 0.6, share: 16 },
        { g: '회사', label: 'IT · 게임 · 플랫폼 기업', s: 0.72, share: 3 },
        { g: '회사', label: '연구소 · 정부출연연구기관', s: 0.82, share: 1 },
        { g: '회사', label: '파견 · 계약직', s: 0.38, share: 5 },
        { g: '창업 · 자영업 · 프리랜서', label: '스타트업 재직', s: 0.58, share: 2.5 },
        { g: '창업 · 자영업 · 프리랜서', label: '스타트업 창업 · 대표', s: 0.55, share: 0.8 },
        { g: '창업 · 자영업 · 프리랜서', label: '자영업 · 가게 운영', s: 0.55, share: 7 },
        { g: '창업 · 자영업 · 프리랜서', label: '프리랜서', sub: '디자인 · 개발 · 번역 · 영상 등', s: 0.5, share: 3.5 },
        { g: '창업 · 자영업 · 프리랜서', label: '크리에이터 · 작가 · 예술가', s: 0.45, share: 1.2 },
        { g: '창업 · 자영업 · 프리랜서', label: '부동산 임대 · 투자업', s: 0.6, share: 0.5 },
        { g: '기술 · 현장 · 서비스', label: '전문 기술직', sub: '전기 · 설비 · 정비 · 건설 기능 등', s: 0.65, share: 5 },
        { g: '기술 · 현장 · 서비스', label: '생산 · 제조 현장직', s: 0.6, share: 4 },
        { g: '기술 · 현장 · 서비스', label: '서비스 · 판매직', sub: '매장 · 고객응대 · 미용 · 요식업 등', s: 0.48, share: 6 },
        { g: '기술 · 현장 · 서비스', label: '운전 · 물류 · 배송', s: 0.5, share: 3 },
        { g: '기술 · 현장 · 서비스', label: '농업 · 어업', s: 0.55, share: 0.5 },
        { g: '기술 · 현장 · 서비스', label: '아르바이트 · 단기 일자리', s: 0.32, share: 7 },
        { g: '지금은 일하지 않아요', label: '실업급여 받으며 구직 중', s: 0.42, share: 2 },
        { g: '지금은 일하지 않아요', label: '학생 · 대학원생', s: 0.48, share: 3 },
        { g: '지금은 일하지 않아요', label: '시험 준비 중', sub: '고시 · 공무원 · 임용 · 자격증', s: 0.42, share: 2 },
        { g: '지금은 일하지 않아요', label: '자산 · 임대소득으로 쉬는 중', s: 0.7, share: 0.5 },
        { g: '지금은 일하지 않아요', label: '이직 · 창업 준비하며 쉬는 중', s: 0.45, share: 1.5 },
        { g: '지금은 일하지 않아요', label: '건강 · 가족 돌봄 등으로 쉬는 중', s: 0.35, share: 3 }
      ]
    },
    {
      id: 'tenure', group: '직업', name: '경력', type: 'choice', title: '같은 분야에서 일한 경력은?', hint: '이직·창업했어도 같은 분야 경력은 포함. 쉬는 중이면 직전까지 경력',
      weight: { male: 3, female: 3 }, latent: 'ses',
      options: byShare([
        { label: '아직 없다', share: 11 },
        { label: '1년 미만', share: 20 },
        { label: '1 ~ 3년', share: 26 },
        { label: '3 ~ 5년', share: 16 },
        { label: '5 ~ 10년', share: 17 },
        { label: '10년 이상', share: 10 }
      ])
    },
    {
      id: 'education', group: '학력', name: '학력', type: 'choice', title: '최종 학력은요?', hint: '졸업 기준',
      weight: { male: 8, female: 8 }, latent: 'ses',
      options: byShare([
        { label: '고졸 이하', share: 29 },
        { label: '전문대 졸업', sub: '2·3년제', share: 22 },
        { label: '4년제 대학 졸업', share: 31 },
        { label: '수도권 주요대 졸업', sub: '서성한 · 중경외시 · 건동홍 등', share: 11 },
        { label: '석·박사', sub: '대학원 졸업', share: 4 },
        { label: '최상위권 대학', sub: 'SKY · 의치한약수 · KAIST · POSTECH', share: 3 }
      ])
    },
    {
      id: 'debts', group: '자산', name: '부채 건전성', type: 'slider', title: '대출은 모두 얼마인가요?',
      hint: '주택담보·전세·신용·학자금 등을 합친 금액. 대출로 산 집은 다음 화면 자산에 넣어요',
      weight: { male: 3, female: 3 }, latent: 'life',
      slider: { log: [100, 500000], unit: '만원', def: () => 0, zeroLabel: '대출 없음', flag: { key: 'high', label: '카드론 · 현금서비스 · 2금융권 대출이 있어요' } },
      display: v => v <= 0 ? '대출 없음' : '총 ' + won(v),
      live: (c, v, o) => {
        const d = dsrOf(o, c.answers.income || 0);
        return debtTotal(o) > 0 ? '연소득 대비 원리금(DSR) 약 <b>' + Math.round(d * 100) + '%</b> · ' + dsrLabel(d) : '30대 가구의 69%는 대출이 있어요';
      },
      value: (c, o) => {
        const d = dsrOf(o, c.answers.income || 0), tot = debtTotal(o);
        return { v: debtScore(o, c.answers.income || 0), label: tot > 0 ? '대출 ' + won(tot) : '대출 없음', note: tot > 0 ? '연소득 대비 원리금(DSR) 약 ' + Math.round(d * 100) + '% · ' + dsrLabel(d) + (o.high ? ' · 고금리 대출 보유' : '') : '30대 가구의 69%는 대출이 있어요 (2025)' };
      }
    },
    {
      id: 'assets', group: '자산', name: '순자산', type: 'slider', title: '내 자산은 모두 얼마인가요?',
      hint: '부동산·보증금·예금·주식·코인 등을 대략 합친 금액. 앞에서 넣은 대출을 빼서 순자산으로 비교해요',
      weight: { male: 9, female: 7 }, latent: 'ses', zmap: true,
      slider: { log: [100, 1000000], unit: '만원', def: c => roundNice(netWorthMedian(c.band) * 1.4), zeroLabel: '거의 없음' },
      display: v => v <= 0 ? '거의 없음' : '총 ' + won(v),
      live: (c, v) => {
        const nw = v - debtTotal(c.answers.debts);
        return '순자산 <b>' + (nw < 0 ? '−' + won(-nw) : won(nw)) + '</b> · ' + c.bandLabel + ' 중 <b>' + topText(netWorthCdf(c.sex, c.band, nw)) + '</b><br><span style="font-size:13px">본인 명의만 · 부모님 돈은 빼고요</span>';
      },
      value: (c, v) => {
        const nw = netWorthOf(c.answers), p = netWorthCdf(c.sex, c.band, nw);
        return { v: zmap(p), p, label: (nw < 0 ? '−' + won(-nw) : won(nw)), note: c.bandLabel + ' 가구 중 ' + topText(p) + ' (중앙값 ' + won(netWorthMedian(c.band)) + ', 2025 가계금융복지조사)' };
      }
    },
    {
      id: 'housing', group: '자산', name: '주거', type: 'choice', title: '지금 사는 곳은?',
      weight: { male: 2, female: 2 }, latent: 'ses', kind: 'score',
      options: [
        { label: '고시원 · 기숙사 · 기타', s: 0.15, share: 5 },
        { label: '월세', s: 0.4, share: 28 },
        { label: '부모님 집', s: 0.45, share: 35 },
        { label: '전세', s: 0.7, share: 20 },
        { label: '내 집 (자가)', s: 1, share: 12 }
      ]
    },
    {
      id: 'height', group: '외모', name: '키', type: 'slider', title: '키는요?', hint: '같은 성별·나이대 평균과 비교해요',
      weight: { male: 6, female: 4 }, latent: 'looks',
      slider: { minBySex: { male: 150, female: 140 }, maxBySex: { male: 200, female: 190 }, step: 1, unit: 'cm', def: c => Math.round(HEIGHT[c.sex].mean[c.band]) },
      display: v => v + 'cm',
      live: (c, v) => c.bandLabel + ' ' + c.who + ' 평균 ' + HEIGHT[c.sex].mean[c.band] + 'cm · <b>' + topText(heightCdf(c.sex, c.band, v)) + '</b>',
      value: (c, v) => { const p = heightCdf(c.sex, c.band, v); return { v: p, p, label: v + 'cm', note: c.bandLabel + ' ' + c.who + ' 중 ' + topText(p) + ' (평균 ' + HEIGHT[c.sex].mean[c.band] + 'cm)' }; }
    },
    {
      id: 'weight', group: '외모', name: '체형(BMI)', type: 'slider', title: '몸무게는요?', hint: '키와 함께 BMI(체질량지수)로 계산해요',
      weight: { male: 5, female: 7 }, latent: 'looks',
      slider: { min: 35, max: 150, step: 1, unit: 'kg', def: c => Math.round((c.sex === 'male' ? 23.5 : 21) * Math.pow((c.answers.height || 170) / 100, 2)) },
      display: v => v + 'kg',
      live: (c, v) => { const b = v / Math.pow((c.answers.height || 170) / 100, 2); return 'BMI <b>' + b.toFixed(1) + '</b> · ' + bmiLabel(b); },
      value: (c, v) => { const b = v / Math.pow((c.answers.height || 170) / 100, 2); return { v: bmiScore(c.sex, b), label: 'BMI ' + b.toFixed(1), note: bmiLabel(b) + ' · 정상 범위(18.5~22.9)일수록 높은 점수' }; }
    },
    {
      id: 'face', group: '외모', name: '얼굴', type: 'choice', title: '외모에 대해 주변에서 듣는 말은?', hint: '솔직할수록 정확해요',
      weight: { male: 9, female: 11 }, latent: 'looks',
      options: byShare([
        { label: '외모 얘기는 거의 안 나온다', share: 22 },
        { label: '평범하다는 말을 듣는다', share: 40 },
        { label: '인상이 좋다 · 호감형이다', share: 23 },
        { label: '잘생겼다 · 예쁘다는 말을 가끔 듣는다', share: 11 },
        { label: '처음 보는 사람에게도 자주 듣는다', share: 4 }
      ])
    },
    {
      id: 'parentAsset', group: '집안', name: '부모 자산', type: 'slider', title: '부모님 순자산은 얼마쯤인가요?',
      hint: '집값 포함, 대출 등 부채를 뺀 금액 (모르면 대략)',
      weight: { male: 6, female: 7 }, latent: 'ses', zmap: true,
      slider: { log: [500, 1000000], unit: '만원', def: () => 23860, zeroLabel: '거의 없음' },
      display: v => v <= 0 ? '거의 없음' : won(v),
      live: (c, v) => '전국 가구 중 <b>' + topText(parentAssetCdf(v)) + '</b> · 중앙값 2억 3,860만원',
      value: (c, v) => { const p = parentAssetCdf(v); return { v: zmap(p), p, label: v <= 0 ? '거의 없음' : won(v), note: '전국 가구 순자산 ' + topText(p) + ' (2025)' }; }
    },
    {
      id: 'parentCare', group: '집안', name: '부모 노후', type: 'choice', title: '부모님 노후 준비는?', hint: '결혼 후 부양 부담 기준',
      weight: { male: 4, female: 4 }, latent: 'ses',
      options: byShare([
        { label: '생활비를 전적으로 지원해야 한다', share: 10 },
        { label: '정기적으로 일부 지원해야 한다', share: 18 },
        { label: '연금·자산으로 대체로 해결된다', share: 47 },
        { label: '노후 걱정 없고 오히려 도움을 받을 수 있다', share: 25 }
      ])
    },
    {
      id: 'personality', group: '성격', name: '성격', type: 'choice', title: '갈등이 생기면 나는?', hint: '연인·친구와의 다툼을 떠올려 보세요',
      weight: { male: 5, female: 8 }, latent: null,
      options: byShare([
        { label: '감정이 앞서서 자주 크게 싸운다', share: 8 },
        { label: '말을 안 하고 피하는 편이다', share: 22 },
        { label: '시간이 걸려도 결국 대화로 푼다', share: 42 },
        { label: '바로 상대 입장을 듣고 차분히 해결한다', share: 28 }
      ])
    },
    {
      id: 'saving', group: '성격', name: '경제 습관', type: 'choice', title: '월급에서 저축·투자 비율은?',
      weight: { male: 1, female: 1 }, latent: 'ses',
      options: byShare([
        { label: '거의 못 한다 (10% 미만)', share: 25 },
        { label: '10 ~ 30%', share: 35 },
        { label: '30 ~ 50%', share: 28 },
        { label: '50% 이상', share: 12 }
      ])
    },
    {
      id: 'smoke', group: '건강', name: '흡연', type: 'choice', title: '담배는요?', hint: '전자담배 포함',
      weight: { male: 2, female: 2 }, latent: 'life',
      optionsBySex: {
        male: byShare([{ label: '피운다', share: 28.5 }, { label: '안 피운다 · 끊었다', share: 71.5 }]),
        female: byShare([{ label: '피운다', share: 4.2 }, { label: '안 피운다 · 끊었다', share: 95.8 }])
      }
    },
    {
      id: 'exercise', group: '건강', name: '운동', type: 'choice', title: '운동은 얼마나 하세요?', hint: '30분 이상 기준',
      weight: { male: 1.5, female: 1.5 }, latent: 'life',
      options: byShare([
        { label: '거의 안 한다', share: 45 },
        { label: '주 1 ~ 2회', share: 30 },
        { label: '주 3회 이상', share: 25 }
      ])
    },
    {
      id: 'drink', group: '건강', name: '음주', type: 'choice', title: '술은요?',
      weight: { male: 0.5, female: 0.5 }, latent: 'life',
      options: byShare([
        { label: '자주, 많이 마신다', share: 12 },
        { label: '일주일에 한 번 이상', share: 23 },
        { label: '한 달에 몇 번', share: 40 },
        { label: '거의 안 마신다', share: 25 }
      ])
    }
  ];

  const GROUPS = ['소득', '자산', '학력', '직업', '외모', '나이', '집안', '성격', '건강'];

  const GRADES = [
    { g: 'S+', top: 0.1, name: '상위 0.1% 이내' },
    { g: 'S', top: 1, name: '상위 0.1~1%' },
    { g: 'A', top: 5, name: '상위 1~5%' },
    { g: 'B', top: 15, name: '상위 5~15%' },
    { g: 'C', top: 35, name: '상위 15~35%' },
    { g: 'D', top: 65, name: '상위 35~65%' },
    { g: 'E', top: 90, name: '상위 65~90%' },
    { g: 'F', top: 100, name: '하위 10%' }
  ];

  // 백분위 → "상위 N%" 문구
  function topText(p) {
    const t = (1 - p) * 100;
    if (t < 0.1) return '상위 0.1% 미만';
    if (t < 1) return '상위 ' + t.toFixed(1) + '%';
    if (t < 10) return '상위 ' + (Math.floor(t * 10) / 10).toFixed(1).replace('.0', '') + '%';
    if (t > 99) return '하위 1%';
    return '상위 ' + Math.round(t) + '%';
  }

  function optionsOf(q, sex) { return q.optionsBySex ? q.optionsBySex[sex] : q.options; }
  function sliderRange(q, sex) {
    const s = q.slider;
    if (s.log) return { min: 0, max: Infinity };
    return { min: s.minBySex ? s.minBySex[sex] : s.min, max: s.maxBySex ? s.maxBySex[sex] : s.max };
  }
  function ctxOf(sex, answers) {
    const age = answers.age != null ? answers.age : 31;
    const band = bandOf(age);
    return { sex, band, bandLabel: bandLabel(band), who: sex === 'male' ? '남성' : '여성', answers };
  }
  // 한 문항 평가
  function evaluate(q, ctx, ans) {
    if (q.type === 'choice') {
      const o = optionsOf(q, ctx.sex)[ans];
      if (q.kind === 'score') return { v: o.s, label: o.label, note: q.id === 'housing' ? '청년 가구 자가 비율 12.2% (2024 주거실태조사)' : q.id === 'job' ? '고용 안정성 기준 (소득은 연소득 문항에서 따로 평가)' : '' };
      return { v: o.p, p: o.p, label: o.label, note: topText(o.p) + (['face', 'personality', 'job', 'saving', 'parentCare', 'tenure'].includes(q.id) ? ' (추정)' : '') };
    }
    return q.value(ctx, ans);
  }

  // raw → 최종 점수(0~100): 시뮬레이션 중앙값을 50점에 맞춤
  function toFinal(raw, sex, calib) {
    const c = calib[sex];
    const v = raw <= c.median ? 50 * (raw - c.min) / (c.median - c.min) : 50 + 50 * (raw - c.median) / (c.max - c.median);
    return Math.max(0, Math.min(100, v));
  }
  function topPercent(final, sex, calib) {
    const q = calib[sex].quantiles, tl = calib[sex].tail;
    if (tl && final >= tl[0]) { // 상위 1% 안쪽은 0.01% 단위 표 사용
      if (final >= tl[tl.length - 1]) return 0.01;
      let j = 0; while (j < tl.length - 1 && tl[j + 1] <= final) j++;
      const fr = tl[j + 1] > tl[j] ? (final - tl[j]) / (tl[j + 1] - tl[j]) : 0;
      return Math.max(0.01, 1 - (j + fr) / 100);
    }
    if (final <= q[0]) return 100;
    if (final >= q[1000]) return 0.01;
    let i = 0; while (i < 1000 && q[i + 1] <= final) i++;
    const frac = q[i + 1] > q[i] ? (final - q[i]) / (q[i + 1] - q[i]) : 0;
    return Math.max(0.1, 100 - (i + frac) / 10);
  }
  const gradeOf = top => GRADES.find(g => top <= g.top) || GRADES[GRADES.length - 1];

  const api = {
    AGE_BANDS, QUESTIONS, GROUPS, GRADES, NTS_TAIL, INCOME_MEDIAN, HEIGHT, BMI_DIST, NW_AGE,
    normCdf, interp, clamp01, bandOf, bandLabel, incomeCdf, incomeMedianAnnual, netWorthCdf, netWorthMedian, netWorthOf, assetTotal, debtTotal, dsrOf, debtScore, dsrLabel, parentAssetCdf,
    heightCdf, zmap, probit, bmiScore, bmiLabel, ageScore, won, logSlider, roundNice, topText,
    optionsOf, sliderRange, ctxOf, evaluate, toFinal, topPercent, gradeOf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.YS = api;
})(typeof window !== 'undefined' ? window : this);
