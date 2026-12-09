const methods = {
  competitive: "일반경쟁",
  limited: "제한경쟁",
  designated: "지명경쟁",
  smallQuote: "소액수의 견적제출",
  quote: "수의 견적제출",
  negotiation: "수의시담",
  multiNegotiation: "다자간수의시담",
  direct: "수의계약",
};

const compact = value => typeof value === "string" ? value.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "") : "";
const participationText = { restricted: "일반 참여 불가", conditional: "자격 확인 후 참여", unknown: "확인 필요" };

export function bidParticipation(notice) {
  const contract = compact(notice.contractMethod);
  const method = compact(notice.bidMethod);
  const kind = compact(notice.noticeKind);
  const title = compact(notice["공고명"]);
  const structured = [method, contract, kind];
  const detected = (code, status, reason) => ({
    code, status, method: methods[code] ?? notice.contractMethod ?? "계약 방식 확인 필요",
    label: participationText[status], reason,
  });

  if (structured.some(value => /다자간(?:전자|수의)?시담|(?:전자|수의)시담다자간/u.test(value))) {
    return detected("multiNegotiation", "restricted", "해당 시담의 대상 업체인지 나라장터 통지를 확인하세요.");
  }
  if (structured.some(value => /전자시담|수의시담/u.test(value))) {
    return detected("negotiation", "restricted", "나라장터에서 시담 대상 업체만 참여하는 방식입니다.");
  }
  if (/지명경쟁/u.test(contract) || notice.conditions?.designatedCompetition === true) {
    return detected("designated", "restricted", "입찰은 지명 업체 대상입니다. 사전심사 접수 여부는 원문에서 확인하세요.");
  }
  if (/1인견적|일인견적/u.test(contract)) {
    return detected("direct", "restricted", "API에 1인 견적 방식으로 표시돼 있습니다.");
  }
  const direct = /수의/u.test(contract);
  const quote = /견적/u.test(contract) || /복수견적|견적입찰|견적제출/u.test(method);
  const invited = /시담|지명업체만|지정업체만/u.test(title);
  if (direct) {
    if (!invited && (/소액수의|수의소액|소액견적/u.test(contract) || /소액수의/u.test(title) && /견적/u.test(title))) {
      return detected("smallQuote", "conditional", "공고의 참가 자격과 견적 제출 기한을 확인하세요.");
    }
    if (!invited && (quote || /수의(?:계약)?견적제출|수의계약견적서제출/u.test(title))) {
      return detected("quote", "conditional", "공고의 참가 자격과 견적 제출 방법을 확인하세요.");
    }
    return detected("direct", "unknown", "수의계약 표시만으로 공개 견적 접수 여부를 확인할 수 없습니다.");
  }
  if (/^일반경쟁/u.test(contract) || /^제한경쟁/u.test(contract)) {
    const code = contract.startsWith("제한") ? "limited" : "competitive";
    return detected(code, invited ? "unknown" : "conditional", invited ?
      "공고 제목에 시담·지명 표시가 있어 참가 범위를 원문에서 확인하세요." : "입찰에 필요한 자격과 제한 조건을 원문에서 확인하세요.");
  }
  return detected("unknown", "unknown", "공개 API에서 일반 업체의 참가 범위를 확인할 수 없습니다.");
}
