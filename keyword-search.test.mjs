import test from "node:test";
import assert from "node:assert/strict";
import { highlightRanges, parseSearch, prepareSearchEntries, searchEntries } from "./site/keyword-search.js";
import { inSearchPeriod } from "./site/notice-search.js";
import { bidParticipation } from "./site/bid-participation.js";

const make = (title, fields = {}) => ({"공고명":title, ...fields});
const titles = (rows, query, sort = "relevance") => searchEntries(prepareSearchEntries(rows), parseSearch(query), sort)
  .map(({notice}) => notice["공고명"]);

test("space means AND, comma means OR, and quotes require adjacent phrase text", () => {
  const rows = ["전시 용역", "상설전시 설계 용역", "행사 운영 대행", "행사 안전관리", "오수처리시설 유지관리 용역", "박물관 통합시스템"].map(x=>make(x));
  assert.deepEqual(titles(rows, "전시  용역"), ["전시 용역", "상설전시 설계 용역"]);
  assert.deepEqual(titles(rows, '"전시 용역"'), ["전시 용역"]);
  assert.deepEqual(titles(rows, "전시 용역, 행사 운영"), ["전시 용역", "행사 운영 대행", "상설전시 설계 용역"]);
  assert.equal(titles(rows, "전시， 박물관").length, 3);
  assert.deepEqual(parseSearch(' ,  "전시, 공연" 용역, ,, '), [["전시, 공연", "용역"]]);
  assert.deepEqual(parseSearch('  "  "  , '), []);
});

test("Korean spacing, Unicode normalization, and English case do not create unrelated matches", () => {
  const rows = ["역사 민속박물관 운영", "역사민속박물관 개관", "발전 시설 유지 용역", "전 시 기획 용역", "AI 서비스", "Maintenance 서비스"].map(x=>make(x));
  assert.equal(titles(rows, "역사민속박물관").length, 2);
  assert.equal(titles(rows, "역사 민속 박물관").length, 2);
  assert.deepEqual(titles(rows, "전시 용역"), ["전 시 기획 용역"]);
  assert.deepEqual(titles(rows, "ａｉ 서비스"), ["AI 서비스"]);
  assert.deepEqual(titles([make("역사 박물관")], "역사 박물관"), ["역사 박물관"]);
});

test("relevance prioritizes the full phrase, order, proximity, and specific terms", () => {
  const rows = ["용역 전시", "전시실 전반 환경 개선을 위한 용역", "전시 기획 용역", "도시 전시 용역 입찰", "전시 용역"].map(x=>make(x));
  assert.deepEqual(titles(rows, "전시 용역"), ["전시 용역", "도시 전시 용역 입찰", "전시 기획 용역", "전시실 전반 환경 개선을 위한 용역", "용역 전시"]);
  assert.deepEqual(titles([make("운영 사업 안내"),make("시설 개보수 안내")], "사업, 시설 개보수"), ["시설 개보수 안내", "운영 사업 안내"]);
  assert.deepEqual(titles([make("고등학교 급식시설 전기공사"),make("학교급식 일부위탁")], "학교 급식"), ["학교급식 일부위탁", "고등학교 급식시설 전기공사"]);
});

test("highlight includes original spacing and only terms from matching groups", () => {
  const title = "국립 역사 민속박물관 AI 기반 기획";
  const matched = searchEntries(prepareSearchEntries([make(title)]), parseSearch("역사민속박물관 ai, 기획 전시"), "relevance")[0];
  assert.deepEqual(highlightRanges(title,matched.terms).map(([start,end])=>title.slice(start,end)), ["역사 민속박물관","AI"]);
  const spaced = "전시   용역";
  assert.deepEqual(highlightRanges(spaced,parseSearch('"전시 용역"')[0]), [[0,spaced.length]]);
  assert.deepEqual(highlightRanges("발전 시설 전시", ["전시"]), [[6,8]]);
});

test("sorting preserves filtered results and follows registered time, deadline, and project budget", () => {
  const base = {publishedAt:"2026-12-09 12:00:00", contractMethod:"제한경쟁", bidMethod:"전자입찰"};
  const a = make("학교 급식 A", {...base, registeredAt:"2026-12-09 11:00:00", "입찰마감일":"2026-12-11 10:00:00", allocatedBudget:"50000"});
  const b = make("학교 급식 B", {...base, registeredAt:"2026-12-10 11:00:00", "입찰마감일":"2026-12-12 10:00:00", "추정가격(원)":"90000"});
  const c = make("학교 급식 C", {...base, registeredAt:"2026-12-10 11:30:00", "입찰마감일":null, allocatedBudget:"120000"});
  const no = make("학교 급식 시담", {...base, contractMethod:"수의계약", bidMethod:"전자시담"});
  const expired = make("학교 급식 마감", {...base, "입찰마감일":"2026-12-10 11:00:00"});
  const asOf = Date.parse("2026-12-10T12:00:00+09:00");
  const accepted = [b,a,expired,c,no].filter(n => inSearchPeriod(n,3,asOf) && bidParticipation(n).status !== "restricted");
  assert.deepEqual(titles(accepted,"학교 급식","latest"), [c,b,a].map(n=>n["공고명"]));
  assert.deepEqual(titles(accepted,"학교 급식","deadline"), [a,b,c].map(n=>n["공고명"]));
  assert.deepEqual(titles(accepted,"학교 급식","amount"), [c,b,a].map(n=>n["공고명"]));
});
