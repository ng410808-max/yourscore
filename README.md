# yourscore — 결혼시장 점수 계산기

2025년 국가통계(소득·순자산·초혼연령·인체치수·국민건강영양조사 등)를 바탕으로, 같은 성별·나이대 안에서 내 위치를 점수와 상위 %로 보여주는 모바일용 테스트 페이지입니다.

## 파일 구성
| 파일 | 역할 |
|---|---|
| `index.html` | 화면 (인트로 → 12문항 → 결과) |
| `config.js` | 문항·선택지·가중치·통계 모델 |
| `calibration.js` | `tools/calibrate.js`가 만든 보정값 (직접 수정 금지) |
| `tools/calibrate.js` | 가상 인구 20만 명 시뮬레이션 → 중앙값 50점 맞춤, 등급 경계 계산 |
| `data/stats-2025.md` | 통계 수치와 출처 |
| `assets/` | 배경음악, 아이콘, OG 이미지 |

## 통계를 갱신할 때
1. `data/stats-2025.md`와 `config.js`의 숫자 수정
2. `node tools/calibrate.js` 실행 → `calibration.js` 다시 생성
3. `index.html`의 `?v=` 버전 값 올리기 (캐시 무효화)

## 로컬 실행
```
python -m http.server 5178
```
