// Shared wire format. Document sentences and filenames are never fact values.
const documents = { proposal:"제안서", priceProposal:"가격제안서·가격입찰서", bidApplication:"입찰참가신청서",
  registration:"사업자등록증", registry:"법인 등기 증명", seal:"인감증명서", usedSeal:"사용인감계", agent:"위임장",
  pledge:"청렴 서약서", references:"실적증명서", direct:"직접생산확인증명서", small:"소기업·소상공인 확인서", sme:"중소기업확인서",
  qualificationProof:"입찰참가자격 증명 서류", foodLicense:"영업 신고증", operationRecord:"위탁급식 운영실적 현황표",
  laborPledge:"근로조건 이행 확약서", financial:"재무제표 증명원", employment:"재직증명서",
  insurance:"보험 가입 증빙", businessPlan:"사업 수행계획서",schoolMealProof:"학교급식 실시 확인서",
  taxProof:"국세·지방세 납세 증명서",credit:"신용평가등급 확인서",laborCost:"조리종사원 인건비 내역",
  softwareProof:"소프트웨어사업자 확인서" };
const regions = { seoul:"서울특별시", busan:"부산광역시", daegu:"대구광역시", incheon:"인천광역시",
  gwangju:"광주광역시", daejeon:"대전광역시", ulsan:"울산광역시", sejong:"세종특별자치시", gyeonggi:"경기도",
  gangwon:"강원특별자치도", chungbuk:"충청북도", chungnam:"충청남도", jeonbuk:"전북특별자치도",
  jeonnam:"전라남도", gyeongbuk:"경상북도", gyeongnam:"경상남도", jeju:"제주특별자치도" };
const positive = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
const integer = (max, unit) => value => positive(value, max) ? String(value) + unit : "";
const money = value => positive(value, 999_999_999_999_999) ? value.toLocaleString("ko-KR") + "원" : "";
const enums = values => value => typeof value === "string" && Object.hasOwn(values, value) ? values[value] : "";
const date = value => {
  if (typeof value !== "string" || !/^20\d{2}-\d\d-\d\d(?: (?:[01]\d|2[0-3]):[0-5]\d)?$/u.test(value)) return "";
  const stamp = new Date(value.slice(0,10) + "T00:00:00.000Z");
  return Number.isFinite(+stamp) && stamp.toISOString().slice(0,10) === value.slice(0,10) ? value : "";
};
const pair = (quantity, units) => value => Array.isArray(value) && value.length === 2 &&
  positive(value[0], quantity) && typeof value[1] === "string" && Object.hasOwn(units,value[1]) ? value[0] + units[value[1]] : "";
const codes = (pattern) => value => typeof value === "string" && pattern.test(value) ? value : "";
const qualifications = {local:"지방계약법 시행령 제13조",national:"국가계약법 시행령 제12조"};
const certificates = {direct:documents.direct,small:documents.small,sme:documents.sme,
  software:"소프트웨어사업자 등록·확인",g2b:"나라장터 입찰참가자격 등록",
  foodService:"식품위생법상 위탁급식영업 신고",buildingHygiene:"건물위생관리업 신고",infoComm:"정보통신공사업 등록"};
const roles = {cook:"조리종사원",manager:"총괄 관리자·책임자",technician:"기술·유지보수 인력"};
const roleQuantity = unit => value => Array.isArray(value) && value.length === 2 && Object.hasOwn(roles,value[0]) &&
  positive(value[1],99) ? roles[value[0]] + " " + value[1] + unit + " 이상" : "";

const rules = {
  topic:["scope","업무 유형 단서",enums({it:"정보화·전산",facilities:"시설·환경",culture:"콘텐츠·행사",
    transport:"운송",research:"조사·교육",engineering:"건설기술"})],
  task:["scope","문서에서 확인한 업무",enums({web:"웹서비스 구축·개선",maintenance:"시스템 유지관리",cleaning:"청소·환경미화",
    inspection:"안전점검·진단",shuttle:"통학·통근 운행",education:"교육 프로그램 운영",video:"영상 제작",survey:"조사·분석",
    cooking:"급식 조리·배식",mealCleanup:"급식 후 세척·청소",foodSchool:"식재료 선정·구매·검수는 학교 담당",
    technicalSupport:"장애 대응·점검 관련 기술 지원",liveStreaming:"온라인 라이브 방송·중계 운영",
    contentPlanning:"콘텐츠 기획",cleaningWaste:"폐기물·쓰레기 수거 또는 분리 처리"})],
  workPurpose:["scope","확인된 목적",enums({stableOperation:"기존 시스템·설비의 안정적 운영"})],
  budget:["budget","문서상 사업금액·예산",money], estimate:["budget","추정가격",money], base:["budget","기초금액",money],
  duration:["period","계약·착수 기준 기간",pair(3660,{day:"일",month:"개월",year:"년"})],
  dateRange:["period","기간",value => Array.isArray(value) && value.length === 2 &&
    date(value[0]) && date(value[1]) && value[0] <= value[1] ? value.join(" ~ ") : ""],
  endDate:["period","종료일",date],
  qualification:["eligibility","자격 관련 법령 언급",enums(qualifications),"information"],
  eligibilityRule:["eligibility","참가 자격에 적용되는 법령",enums(qualifications),"required"],
  industryCode:["restrictions","입찰 관련 업종 코드",codes(/^\d{4}$/u)],
  region:["restrictions","언급된 소재지 제한",enums(regions)],
  regionRequired:["restrictions","주된 영업소의 필수 소재지",enums(regions),"required"],
  industryRegistration:["restrictions","공고에 명시된 등록 업종",enums({software1468:"소프트웨어사업자(컴퓨터관련서비스사업, 1468)",
    cleaning1162:"건물위생관리업(1162)"}),"required"],
  industryAlternative:["restrictions","둘 중 하나의 신고 업종을 충족",enums({video:"비디오물제작업(3244) 또는 방송영상독립제작사(3230)"}),"required"],
  productCode:["licenses","직접생산확인 관련 세부품명 번호",codes(/^[2-9]\d{9}$/u)],
  directProduct:["licenses","직접생산확인 적용 품목",enums({maintenance:"정보시스템유지관리서비스(8111189901)",
    cleaning:"건물청소서비스(7611150101)",video:"동영상제작서비스(8213160301)"}),"required"],
  certificate:["licenses","언급된 면허·인증·등록",enums(certificates),"information"],
  licenseRequired:["licenses","자격에 명시된 필수 면허·증빙",enums(certificates),"required"],
  companySize:["experience","기업 규모 조건 단서",enums({small:"소기업·소상공인",sme:"중소기업"})],
  companyRequired:["experience","공고가 요구하는 기업 규모 확인",enums({small:documents.small,sme:documents.sme,
    smeWide:"중기업·소기업·소상공인 확인서"}),"required"],
  experienceYears:["experience","언급된 실적 기간(최근)",integer(99,"년")],
  experienceCount:["experience","실적 기준 건수·이상",integer(999,"건")],
  experienceRequired:["experience","참가 자격에 필요한 최소 실적",value => positive(value,999) ? value + "건 이상" : "","required"],
  experienceComparable:["experience","같은 업무의 인정 실적",value => Array.isArray(value) && value.length === 3 &&
    ["정보시스템 유지보수","영상 제작","건물 청소","학교급식","교육 운영"].includes(value[0]) &&
    positive(value[1],20) && positive(value[2],99) ? value[0]+" · 최근 "+value[1]+"년 내 "+value[2]+"건 이상" : "","required"],
  experienceInEvaluation:["experience","실적의 용도",enums({scored:"실적이 평가·배점 항목에 사용됨"}),"information"],
  staffCount:["personnel","언급된 인력 최소 인원",integer(999,"명")],
  staffYears:["personnel","언급된 인력 최소 경력",integer(60,"년")],
  roleMinimum:["personnel","역할별 인원 기준",roleQuantity("명")],
  roleExperience:["personnel","역할별 경력 기준",roleQuantity("년")],
  roleScoring:["evaluation","조리사 자격 보유 인원 평가 구간",value =>
    Array.isArray(value) && value.length === 3 && value[0] === "cook" && positive(value[1],99) &&
      positive(value[2],100) ? value[1] + "명 이상일 때 " + value[2] + "점" : "","information"],
  staffMinimumWage:["personnel","조리종사원 최저 시급",money,"required"],
  document:["documents","언급된 서류·필수 여부 확인 필요",enums(documents),"information"],
  requiredDocument:["documents","제출 의무 근거가 있는 서류",enums(documents),"required"],
  conditionalDocument:["documents","조건이 적용될 때 제출할 서류",enums(documents),"conditional"],
  optionalDocument:["documents","공고가 선택으로 표시한 서류",enums(documents),"optional"],
  proposalCopies:["documents","제안서 제출 부수",integer(50,"부"),"required"],
  submissionMethod:["documents","확인된 제출 방법",enums({g2b:"나라장터 전자 제출",visit:"방문 제출"})],
  proposalMethod:["documents","제안서 제출 방법",enums({visit:"직접 방문 제출",efiling:"e-발주시스템 전자 제출"}),"required"],
  priceMethod:["documents","가격입찰서 제출 방법",enums({g2b:"나라장터 전자 제출"}),"required"],
  submissionFormat:["documents","요구한 제안서 파일 형식",enums({pdf:"PDF 파일"}),"required"],
  proposalDeadline:["schedule","제안서 제출 마감(한국시간)",date],
  bidDeadline:["schedule","입찰 마감(한국시간)",date],
  opening:["schedule","개찰 일시(한국시간)",date],
  technical:["evaluation","기술평가",pair(100,{point:"점",percent:"%"})],
  price:["evaluation","가격평가",pair(100,{point:"점",percent:"%"})],
  evaluationRule:["evaluation","평가 산정 방식",enums({dropExtremes:"심사위원 점수 중 최고점과 최저점 제외"})],
  joint:["cooperation","공동수급",enums({allowed:"허용",prohibited:"불허"})],
  subcontract:["cooperation","하도급",enums({allowed:"허용",prohibited:"불허"})],
  risk:["risks","공고에 확인된 주의사항",enums({missingInvalid:"필수 입찰서 또는 제안서가 누락되면 무효",
    variableMeals:"급식 인원·일수 등의 변경에 따라 계약금액이 조정될 수 있음",
    priceAbove:"사업금액을 초과한 입찰가격은 협상 대상에서 제외"})],
  technicalSupportProof:["licenses","기술지원 증빙 조건",enums({manufacturer:"제조사·공급사의 물품공급 또는 기술지원 협약 관련 증빙"}),
    "conditional"],
  awardThreshold:["evaluation","적격심사 종합평점 기준",value => positive(value,100) ? value+"점 이상" : "","information"],
  exceptionRule:["risks","낙찰자에게 적용되는 예외",enums({winnerMaintainsRegion:"낙찰자는 계약 체결일까지 소재지 요건 유지"}),"exception"],
  lateSmeProofDays:["experience","마감 전 확인서 신청 업체의 별도 증빙 기한",
    value => positive(value,30) ? "제안서 제출일부터 " + value + "일 이내" : "","exception"],
};

export const browserOnlyFact = type => ["technicalSupportProof","awardThreshold","experienceComparable"].includes(type);
export function publicGeminiPayload(payload) {
  return {notice:payload.notice,files:payload.files,facts:payload.facts
    .filter(([type,value])=>!browserOnlyFact(type) && publicFact(type,value))};
}
export const maxFactRows = 72;
export const maxFactFiles = 4;
export const autoFactCategories = ["공고문","제안요청서","과업지시서"];
export const excludedAttachmentName = /비공개|대외비|내부용|보안서약|개인정보|열람\s*제한/u;
export const excludedAttachmentText = /(?:본\s*(?:문서|자료)|이\s*(?:문서|자료)|해당\s*첨부(?:파일)?).{0,40}(?:외부\s*(?:제공|전송|배포)(?:를|을)?\s*(?:금지|불가|제한)|무단.{0,12}(?:복제|배포|전송).{0,10}금지)|(?:^|[\r\n])\s*(?:대외비|비공개용)(?:\s|$)/u;

export function isConversion(file) {
  return file.format === "pdf" && /변환본\s*[)）]?$/u.test(file.documentLabel ?? "");
}

export function pairedOriginal(file, files) {
  if (!isConversion(file)) return undefined;
  const stem = name => name.normalize("NFC").replace(/\.[a-z0-9]+$/iu,"").replace(/\s*[(（]변환본[)）]\s*$/u,"").trim();
  const candidates = files.filter(other => other.category === file.category && !isConversion(other) &&
    (other.documentLabel ?? "").replace(/\s*[（(]원본[)）]$/u,"") === file.documentLabel.replace(/\s*[（(]변환본[)）]$/u,""));
  return candidates.find(other => stem(other.filename) === stem(file.filename)) ??
    (candidates.length === 1 ? candidates[0] : undefined);
}

export function publicFact(type, value) {
  if (typeof type !== "string" || !Object.hasOwn(rules, type)) return undefined;
  const [section,label,encode,forceType] = rules[type];
  const rendered = encode(value);
  if (rendered) return { section, text: label + ": " + rendered, forceType };
}

export function factLocation(input) {
  if (!Array.isArray(input)) return undefined;
  if (input.length === 1 && positive(input[0],60)) return {page:input[0]};
  if (input.length === 2 && positive(input[1],4000)) {
    if (input[0] === 0) return {paragraph:input[1]};
    if (positive(input[0],4000)) return {section:input[0],paragraph:input[1]};
  }
}
