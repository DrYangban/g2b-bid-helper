"""Find bounded, structured procurement facts and locations. No excerpts leave this module."""

from collections import defaultdict
from datetime import date, time
import re
import unicodedata


RULE_VERSION = 3
FIELDS = (
    "scope", "budget", "period", "eligibility", "region_industry", "licenses",
    "experience", "documents", "schedule", "evaluation", "joint_subcontract",
)
HEADINGS = {
    "scope": r"(?:사업|과업|용역)(?:의)?\s*(?:목적|개요|범위|내용|배경\s*및\s*목적)|추진\s*(?:목적|배경)|주요\s*(?:과업|업무)",
    "budget": r"사\s*업\s*(?:예산|비)|소요\s*예산|용역\s*(?:예정\s*금액|금액|비)|과업\s*예정\s*액|배정\s*예산|예산\s*(?:금액|액)|기초\s*금액|추정\s*(?:가격|금액)",
    "period": r"(?:사업|용역|이행|과업|수행|계약)\s*기간|용역\s*기한|납품\s*기한",
    "eligibility": r"(?:입찰|응찰|제안)\s*(?:참가|참여)\s*자격|입찰\s*자격|신청\s*자격",
    "region_industry": r"지역\s*제한|업종\s*(?:제한|코드)|참가\s*가능\s*지역|소재지\s*제한",
    "licenses": r"면허\s*(?:조건|요건|등록)|인증\s*(?:조건|요건)|직접\s*생산\s*확인|소기업.{0,8}확인서|중소기업.{0,8}확인서",
    "experience": r"(?:유사(?:\s*사업)?|수행|용역|이행|납품|동종)\s*(?:수행\s*)?실적",
    "documents": r"필수\s*(?:제출\s*)?서류|제출\s*(?:서류|자료|목록)|구비\s*서류|제안서\s*구비",
    "schedule": r"입찰\s*일정|제안서.{0,20}?(?:제출|접수)|입찰서\s*(?:제출|접수)|입찰\s*마감|투찰\s*(?:마감|기간)|개찰\s*(?:일시|일정|일)",
    "evaluation": r"평가\s*(?:기준|항목|방법|배점)|기술\s*(?:능력)?\s*평가|입찰\s*가격\s*평가",
    "joint_subcontract": r"공동\s*(?:수급|도급|계약|이행)|컨소시엄|하\s*도\s*급",
}
HEADING_PREFIX = r"^\s*(?:[○●□■▪※ㆍ·*\-]\s*|(?:\(?[0-9]{1,2}\s*[.)]|[0-9]{1,2}\s+|\(?[가-하]\s*[.)]|[ⅠⅡⅢⅣⅤⅥ]{1,4}[.)]?)\s*)*"
HEAD = {key: re.compile(HEADING_PREFIX + "(" + pattern + r")(?=$|[ \t:：({\[])")
        for key, pattern in HEADINGS.items()}
ANCHOR = {key: re.compile(pattern) for key, pattern in HEADINGS.items()}

MONEY = re.compile(r"(?<![\d,])(?:금\s*)?([1-9]\d{0,2}(?:,\s*\d{3})+|[1-9]\d{0,13})\s*(?:(천|백만|억)\s*)?원(?:정)?(?![가-힣])")
MONEY_KIND = ANCHOR["budget"]
DATE = re.compile(r"(?<!\d)(20\d{2})\s*(?:년|[./-])\s*(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})(?:일|\.)?(?!\d)")
SHORT_DATE = re.compile(r"^\s*(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})(?:일|\.)?(?!\d)")
TIME = re.compile(r"^\s*(?:\([월화수목금토일]\)|[월화수목금토일]요일)?[,\s]*(\d{1,2})\s*[:시]\s*(\d{2})(?:분)?(?!\d)")
RANGE_SEPARATOR = re.compile(r"[~∼～]|부터")
DURATION = re.compile(r"(?:계약\s*체결일|계약\s*\(착수\)\s*일(?:\s*\(D\))?|계약일|착수일|착수)\s*(?:로부터|부터)\s*(\d{1,4})\s*(개월|일|년)(?![가-힣])")
CODE = re.compile(r"(?:업종|등록)\s*(?:코드|번호)\s*[:：(\s]*([0-9]{4})(?!\d)")
EXPERIENCE = re.compile(r"최근\s*(\d{1,2})\s*년\s*(?:이내|이상|간)")
EXPERIENCE_COUNT = re.compile(r"(\d{1,3})\s*건\s*이상")
FINDINGS_LIMIT = 10
REFERENCES_LIMIT = 5

TOPICS = {
    "it": r"전산|정보\s*시스템|소프트웨어|웹사이트|홈페이지|정보화|시스템|서버",
    "facilities": r"환경미화|청소|시설\s*관리|경비|방역|폐기물|수질|정화",
    "culture": r"행사|축제|영상|홍보|전시|콘텐츠|디자인",
    "transport": r"통학|운송|통근|수송|차량|버스",
    "research": r"연구|조사|교육|연수|컨설팅",
    "engineering": r"설계|감리|측량|안전진단|건설사업관리",
}
TOPIC_HEADER = re.compile(HEADING_PREFIX + r"((?:(?:사\s*업|용\s*역|과\s*업|입찰)\s*(?:건\s*)?명|공\s*고\s*명|건\s*명)(?=$|\s*[:：])|(?:주요\s*(?:업무|과업)|과업\s*내용)(?=$|[\s:：]))")
QUALIFICATIONS = {
    "local": r"(?:지방계약법|지방자치단체를\s*당사자로\s*하는\s*계약에\s*관한\s*법률)\s*시행령\s*제\s*13\s*조",
    "national": r"(?:국가계약법|국가를\s*당사자로\s*하는\s*계약에\s*관한\s*법률)\s*시행령\s*제\s*12\s*조",
}
REGIONS = {
    "seoul": "서울특별시", "busan": "부산광역시", "daegu": "대구광역시",
    "incheon": "인천광역시", "gwangju": "광주광역시", "daejeon": "대전광역시",
    "ulsan": "울산광역시", "sejong": "세종특별자치시", "gyeonggi": "경기도",
    "gangwon": "강원(?:특별자치도|도)", "chungbuk": "충청북도", "chungnam": "충청남도",
    "jeonbuk": "전북특별자치도|전라북도", "jeonnam": "전라남도", "gyeongbuk": "경상북도",
    "gyeongnam": "경상남도", "jeju": "제주(?:특별자치도|도)",
}
CERTIFICATES = {
    "direct": r"직접\s*생산\s*확인\s*증명서",
    "small": r"소기업\s*[·ㆍ,및 ]*\s*소상공인\s*확인서|소기업\s*확인서|소상공인\s*확인서",
    "sme": r"중\s*소\s*기업\s*확인서",
    "software": r"소프트웨어\s*사업자\s*(?:등록|신고|확인서)|소프트웨어\s*사업자\s*일반\s*현황\s*관리\s*확인서",
    "g2b": r"(?:나라장터|국가종합전자조달시스템).{0,35}입찰\s*참가\s*자격\s*등록",
}
DOCUMENTS = {
    "proposal": r"(?<!가격)(?<!사업)제안서(?!\s*(?:평가|작성\s*요령))", "priceProposal": r"가격\s*제안서",
    "bidApplication": r"입찰\s*참가\s*신청서", "registration": r"사업자\s*등록증",
    "registry": r"법인\s*등기\s*(?:부\s*)?(?:등본|사항\s*증명서)",
    "seal": r"인감\s*증명서", "usedSeal": r"사용\s*인감계",
    "agent": r"위임장", "pledge": r"청렴\s*(?:계약\s*)?(?:이행\s*)?서약서", "references": r"실적\s*증명서",
    "direct": CERTIFICATES["direct"], "small": CERTIFICATES["small"], "sme": CERTIFICATES["sme"],
}
REQUIRED_DOCUMENT_HEADING = re.compile(HEADING_PREFIX + r"필수\s*(?:제출\s*)?서류(?=$|[\s:：({\[])")
CONDITIONAL_DOCUMENT = re.compile(
    r"해당\s*(?:시|자|업체|하는\s*경우|되는\s*경우|자만)|경우(?:에만)?|생략|면제|선택|예시|"
    r"필요\s*시|대리인|요청\s*시|납부\s*대상자|제출\s*(?:불요|제외|하지\s*않|할\s*수\s*있)"
)
EXPLICIT_DOCUMENT_DUTY = re.compile(
    r"반드시.{0,42}제출|제출\s*(?:하여야|해야|하시기|필수|의무)|필수로.{0,18}제출"
)
JOINT = {
    "joint": r"공동\s*(?:수급|도급|계약|이행)(?:\s*체)?|컨소시엄",
    "subcontract": r"하\s*도\s*급",
}
PERMISSION = re.compile(r"허용\s*(?:하지|되지)\s*(?:않|아니)|인정\s*(?:하지|되지)\s*(?:않|아니)|미\s*허용|불\s*허|불\s*가|금\s*지|허\s*용|가능")
SCHEDULES = {
    "proposalDeadline": r"제안서.{0,20}?(?:제출|접수)(?:\s*(?:마감|기간|일시|일자|기한))*",
    "bidDeadline": r"(?:전자\s*|가격\s*)?입찰(?:서|가격서)?\s*(?:마감|제출|접수)(?:\s*(?:마감|기간|일시|일자|기한))*|투찰\s*(?:마감|기간)",
    "opening": r"개찰\s*(?:일시|일정|일)",
}
WEIGHTS = {
    "technical": r"기술\s*(?:능력)?\s*평가",
    "price": r"(?:입찰\s*)?가격\s*평가",
}
ENUMS = {"topic": TOPICS, "region": REGIONS, "qualification": QUALIFICATIONS,
         "certificate": CERTIFICATES, "document": DOCUMENTS, "requiredDocument": DOCUMENTS}
ATTRS = {
    "scope": ("topic",), "budget": ("budget", "estimate", "base"), "period": ("duration", "dateRange", "endDate"),
    "eligibility": ("qualification",), "region_industry": ("region", "industryCode"), "licenses": ("certificate",),
    "experience": ("experienceYears", "experienceCount"), "documents": ("document", "requiredDocument"),
    "schedule": tuple(SCHEDULES), "evaluation": tuple(WEIGHTS), "joint_subcontract": tuple(JOINT),
}
SINGLE = {"budget", "estimate", "base", "duration", "dateRange", "endDate", *SCHEDULES, *JOINT}


def _dated(year, month, day, tail):
    try:
        found = date(year, month, day).isoformat()
        if after := TIME.match(tail):
            found += " " + time(*map(int, after.groups())).isoformat(timespec="minutes")
        return found
    except ValueError:
        return None


def _dates(text):
    matches = list(DATE.finditer(text))
    found = [value for match in matches
             if (value := _dated(*map(int, match.groups()), text[match.end():]))]
    if len(matches) == len(found) == 1 and (separator := RANGE_SEPARATOR.search(text, matches[0].end())):
        tail = text[separator.end():]
        if short := SHORT_DATE.match(tail):
            year, start_month, _ = map(int, matches[0].groups())
            month, day = map(int, short.groups())
            if month < start_month:
                year += 1
            if end := _dated(year, month, day, tail[short.end():]):
                found.append(end)
    return found


def _rows(parts):
    for part in parts:
        position = {key: value for key in ("page", "section", "paragraph", "line")
                    if type(value := part.get(key)) is int and 1 <= value <= 100_000}
        if not position:
            continue
        for line in part["text"].splitlines():
            normalized = re.sub(r"[ \t]+", " ", unicodedata.normalize("NFKC", line)).strip()
            if normalized:
                yield normalized[:600], position


def _matching_labels(patterns, text):
    return (label for label, pattern in patterns.items() if re.search(pattern, text))


def _candidates(field, text, required_section=False):
    if field == "scope":
        if title := TOPIC_HEADER.match(text):
            yield from (("topic", label) for label in _matching_labels(TOPICS, text[title.end():]))
    elif field == "budget":
        labels = list(MONEY_KIND.finditer(text))
        for index, label in enumerate(labels):
            tail = text[label.end():labels[index + 1].start() if index + 1 < len(labels) else None]
            match = MONEY.search(tail[:65])
            if not match or not re.fullmatch(r"(?:은|는|이|가)?[\s:：=\]()【】\[.·※]*(?:금\s*)?", tail[:match.start()]):
                continue
            if re.match(r"\s*(?:이상|이하|초과|미만|범위|절사)", tail[match.end():]):
                continue
            if update := re.match(r"\s*→\s*", tail[match.end():]):
                if new_amount := MONEY.match(tail, match.end() + update.end()):
                    match = new_amount
            number = int(re.sub(r"\D", "", match[1])) * {None: 1, "천": 1000, "백만": 1000000, "억": 100000000}[match[2]]
            label_text = label[0].replace(" ", "")
            kind = "estimate" if label_text.startswith("추정") else "base" if label_text.startswith("기초") else "budget"
            if 0 < number < 10**15:
                yield kind, number
    elif field == "period":
        if match := DURATION.search(text):
            quantity = int(match[1])
            if 0 < quantity <= {"일": 3660, "개월": 120, "년": 10}[match[2]]:
                yield "duration", [quantity, {"일": "day", "개월": "month", "년": "year"}[match[2]]]
        dates = _dates(text)
        if len(dates) == 2 and dates[0] <= dates[1] and RANGE_SEPARATOR.search(text):
            yield "dateRange", dates
        elif len(dates) == 1 and "까지" in text and re.search(r"계약|착수", text):
            yield "endDate", dates[0]
    elif field == "eligibility":
        yield from (("qualification", label) for label in _matching_labels(QUALIFICATIONS, text))
    elif field == "region_industry":
        if re.search(r"지역\s*제한|본점|주된\s*(?:영업소|사업장)|법인\s*등기부상", text):
            yield from (("region", label) for label in _matching_labels(REGIONS, text))
        yield from (("industryCode", match[1]) for match in CODE.finditer(text))
    elif field == "licenses":
        yield from (("certificate", label) for label in _matching_labels(CERTIFICATES, text))
    elif field == "experience":
        if (match := EXPERIENCE.search(text)) and int(match[1]) > 0:
            yield "experienceYears", int(match[1])
        if (match := EXPERIENCE_COUNT.search(text)) and int(match[1]) > 0:
            yield "experienceCount", int(match[1])
    elif field == "documents":
        if re.search(r"(?:제출|접수)\s*(?:기간|일정|일시|기한|마감)", text) and not ANCHOR["documents"].search(text):
            return
        names = set(_matching_labels(DOCUMENTS, text))
        if "priceProposal" in names and not re.search(r"(?:기술\s*|정성\s*|정량\s*|사업\s*)제안서|제안서\s*(?:[1-9]|및)", text):
            names.discard("proposal")
        mandatory = not CONDITIONAL_DOCUMENT.search(text) and (
            required_section or len(names) == 1 and EXPLICIT_DOCUMENT_DUTY.search(text)
        )
        yield from (("requiredDocument" if mandatory else "document", label) for label in DOCUMENTS if label in names)
    elif field == "schedule":
        if re.search(r"접수\s*(?:개시|시작)|제출\s*(?:개시|시작)|입찰\s*공고일|재입찰", text):
            return
        matches = sorted((match.start(), kind, match.end()) for kind, pattern in SCHEDULES.items()
                         if (match := re.search(pattern, text)))
        for index, (_, kind, end) in enumerate(matches):
            boundary = next((start for start, _, _ in matches[index + 1:] if start >= end), None)
            tail = text[end:boundary]
            dates = _dates(tail[:120])
            if len(dates) == 1 and not RANGE_SEPARATOR.search(tail) and ("기간" not in text[:end] or re.search(r"마감|종료", text[:end])):
                yield kind, dates[0]
            elif len(dates) == 2 and "→" in tail:
                yield kind, dates[1]
            elif len(dates) == 2 and "opening" != kind and RANGE_SEPARATOR.search(tail) and dates[0] <= dates[1]:
                yield kind, dates[1]
    elif field == "evaluation":
        for kind, pattern in WEIGHTS.items():
            match = re.search(pattern + r"\s*[:：=(\[]?\s*(\d{1,3})\s*(점|%)", text)
            if match and 0 < (weight := int(match[1])) <= 100:
                yield kind, [weight, "point" if match[2] == "점" else "percent"]
    elif field == "joint_subcontract":
        matches = sorted((match.start(), kind, match.end()) for kind, pattern in JOINT.items()
                         if (match := re.search(pattern, text)))
        for index, (_, kind, end) in enumerate(matches):
            tail = text[end:matches[index + 1][0] if index + 1 < len(matches) else None][:52]
            applicable = PERMISSION.search(tail)
            if applicable and re.match(r"^[\s:：().\[\]]*(?:은|는|이|가|의|\s)*(?:허용\s*여부\s*[:：]?\s*|원칙적으로\s*)?", tail):
                before = re.sub(r"\s+", "", tail[:applicable.start()])
                if re.fullmatch(r"[:：().\[\]은는이가의]*(?:허용여부[:：]?|원칙적으로)?", before):
                    phrase = applicable[0].replace(" ", "")
                    if phrase == "허용" and re.match(r"\s*(?:여부|하는|시|대상|범위|조건)", tail[applicable.end():]):
                        continue
                    allowed = phrase in {"허용", "가능"}
                    yield kind, "allowed" if allowed else "prohibited"


def summarize_documents(parsed_documents):
    fields = {field: {"status": "missing", "findings": [], "references": []} for field in FIELDS}
    for doc, parsed in enumerate(parsed_documents):
        rows = list(_rows(parsed.get("parts", [])))
        docs_context = 0
        required_heading = None
        for index, (line, position) in enumerate(rows):
            location = {"doc": doc, **position}
            headings = {field: HEAD[field].match(line) for field in FIELDS}
            headings["scope"] = TOPIC_HEADER.match(line) or headings["scope"]
            if headings["documents"]:
                docs_context = 7
                required_heading = location if REQUIRED_DOCUMENT_HEADING.match(line) else None
            elif any(match for field, match in headings.items() if field not in {"licenses", "eligibility"}):
                docs_context = 0
                required_heading = None
            if CONDITIONAL_DOCUMENT.search(line):
                required_heading = None
            for field, output in fields.items():
                anchored = bool(ANCHOR[field].search(line))
                if field == "scope":
                    anchored |= headings["scope"] is not None
                if field == "eligibility":
                    anchored |= any(_matching_labels(QUALIFICATIONS, line))
                if field == "region_industry":
                    anchored |= bool(re.search(r"본점|주된\s*영업소|법인\s*등기부상", line))
                if field == "licenses":
                    anchored |= any(_matching_labels(CERTIFICATES, line))
                if field == "experience":
                    anchored |= bool(re.search(r"실적.{0,16}\d+\s*건\s*이상", line))
                if field == "documents":
                    anchored |= docs_context > 0 or bool(EXPLICIT_DOCUMENT_DUTY.search(line)) or bool(
                        re.search(r"제출(?:하여|해야|하시|할|기한)|제출\s*:", line))
                if not anchored:
                    continue
                required_section = field == "documents" and docs_context > 0 and required_heading is not None
                immediate = list(_candidates(field, line, required_section))
                evidence = location
                heading = headings[field]
                if not immediate and heading and index + 1 < len(rows) and re.fullmatch(r"[\s:：.()]*", line[heading.end():]):
                    next_line, next_location = rows[index + 1]
                    immediate = list(_candidates(field, line + " : " + next_line, required_section))
                    if immediate:
                        evidence = {"doc": doc, **next_location}
                references = output["references"]
                if (heading or immediate) and len(references) < REFERENCES_LIMIT and location not in references:
                    references.append(location)
                for kind, value in immediate:
                    existing = next((item for item in output["findings"] if item["type"] == kind and item["value"] == value), None)
                    locations = [evidence]
                    if kind == "requiredDocument" and required_section and required_heading != evidence:
                        locations.append(required_heading)
                    if existing:
                        if evidence not in existing["at"] and len(existing["at"]) < 2:
                            existing["at"].append(evidence)
                    else:
                        if kind == "requiredDocument" and len(output["findings"]) >= FINDINGS_LIMIT:
                            mention = next((i for i, item in enumerate(output["findings"]) if item["type"] == "document"), None)
                            if mention is not None:
                                output["findings"].pop(mention)
                        if len(output["findings"]) < FINDINGS_LIMIT:
                            output["findings"].append({"type": kind, "value": value, "at": locations})
            docs_context = max(0, docs_context - 1)
    for key, output in fields.items():
        if key == "documents":
            required = {item["value"] for item in output["findings"] if item["type"] == "requiredDocument"}
            output["findings"] = [item for item in output["findings"]
                                  if item["type"] == "requiredDocument" or item["value"] not in required]
        if key == "schedule":
            timed = {(item["type"], item["value"][:10]) for item in output["findings"] if len(item["value"]) > 10}
            output["findings"] = [item for item in output["findings"]
                                  if len(item["value"]) > 10 or (item["type"], item["value"]) not in timed]
        per_kind = defaultdict(int)
        for item in output["findings"]:
            per_kind[item["type"]] += 1
        if any(kind in SINGLE and count > 1 for kind, count in per_kind.items()):
            output["status"] = "conflict"
        elif output["findings"]:
            output["status"] = "found"
        elif output["references"]:
            output["status"] = "located"
    return fields


# The external report receives only these fixed labels, bounded counts and dates.
PUBLIC_CERTIFICATES = {
    **CERTIFICATES,
    "small": r"(?<!중)소기업\s*(?:또는|및|[·ㆍ, ]+)?\s*소상공인\s*확인서|(?<!중)소기업\s*확인서|소상공인\s*확인서",
    "software": r"소프트웨어\s*사업자(?:\s*\(.{0,45}?\))?\s*(?:등록|신고|확인서)",
    "foodService": r"위탁\s*급식\s*영업(?:\s*신고증)?",
    "buildingHygiene": r"건물\s*위생\s*관리업",
    "direct": r"직접\s*생산\s*(?:확인\s*)?증명서",
    "infoComm": r"정보\s*통신\s*(?:공사)?사업자|정보\s*통신\s*공사업",
}
PUBLIC_DOCUMENTS = {
    **DOCUMENTS,
    "priceProposal": r"가격\s*(?:제안서|입찰서)",
    "qualificationProof": r"입찰\s*참가\s*자격을?\s*증명하는\s*서류|입찰\s*참가\s*자격\s*등록증",
    "foodLicense": r"(?:위탁\s*급식\s*)?영업\s*신고증",
    "operationRecord": r"위탁\s*급식\s*운영\s*실적\s*현황표",
    "laborPledge": r"근로\s*조건\s*이행\s*확약서",
    "financial": r"재무\s*제표(?:\s*증명원)?",
    "employment": r"재직\s*증명서",
    "insurance": r"보험\s*가입\s*증명서|보험\s*증권",
    "businessPlan": r"사업\s*수행\s*계획서",
    "schoolMealProof": r"학교\s*급식\s*실시\s*확인서",
    "taxProof": r"(?:국세|지방세).{0,16}납세\s*증명서",
    "credit": r"신용\s*평가\s*등급\s*확인서",
    "laborCost": r"조리\s*종사원.{0,18}인건비\s*내역",
    "softwareProof": PUBLIC_CERTIFICATES["software"],
}
PUBLIC_TASKS = {
    "maintenance": r"(?:정보\s*시스템|전산\s*시스템|통합\s*정보\s*시스템).{0,20}유지\s*(?:보수|관리)",
    "technicalSupport": r"(?:장애\s*(?:복구|조치|대응)|정기\s*점검|기술\s*지원)",
    "liveStreaming": r"(?:유튜브|온라인).{0,18}(?:라이브|실시간)\s*(?:방송|중계|운영)?",
    "video": r"(?:홍보\s*영상|동영상|방송용\s*영상).{0,18}제작",
    "contentPlanning": r"(?:콘텐츠|방송)\s*(?:를\s*)?기획(?:\s*및\s*운영)?",
    "cleaning": r"건물\s*청소|환경\s*미화|청소\s*용역",
    "cleaningWaste": r"(?:폐기물|쓰레기).{0,12}(?:수거|분리\s*배출|처리)",
    "cooking": r"(?:급식\s*)?조리\s*[,·및과 ]+\s*배식",
    "mealCleanup": r"(?:배식|세척)\s*[,·및과 ]+\s*(?:세척|청소)",
    "foodSchool": r"식재료.{0,45}(?:학교에서\s*담당|학교가\s*담당)",
}
PUBLIC_DUTY = re.compile(r"갖춘\s*(?:자|업체)|소\s*지(?:한|하고|하여야)|보유(?:한|하고|하여야)|신고\s*를?\s*필|"
                         r"(?:신고|등록)(?:한|된|을\s*마친)|(?:등록|제출)하여야|충족하여야|필수")
PUBLIC_EXCEPTION = re.compile(r"(?:제외|예외|다만|단[,，:： ]|면제|신청한\s*업체는|경우에만)")
PUBLIC_DOC_HEADER = re.compile(HEADING_PREFIX + r"(?:(?:입찰\s*등록\s*시\s*)?제출\s*서류|구비\s*서류|입찰\s*등록\s*서류|제출하는\s*서류)(?=$|[\s:：({\[])")
PUBLIC_LIST = re.compile(r"^\s*(?:[0-9]{1,2}[.)]|[가-하][.)]|[○ㆍ·▪●□*]|[-–])\s*")
PUBLIC_SECTION_END = re.compile(r"^\s*[0-9]{1,2}\.\s*(?:개찰|입찰\s*무효|입찰\s*보증|제안서\s*평가|낙찰|기타|협상|계약|업체\s*선정|제안서\s*제출)")
PUBLIC_ELIGIBILITY = re.compile(HEADING_PREFIX + r"(?:입찰|견적\s*(?:서\s*)?제출|응찰|제안)\s*(?:참가|참여)\s*자격")
PUBLIC_LAW = {label: re.compile(pattern.replace(r"\s*시행령\s*제", r"\s*[」｣”]?\s*시행령\s*[」｣”]?\s*제"))
              for label, pattern in QUALIFICATIONS.items()}


def summarize_public_document(parsed):
    fields = summarize_documents([parsed])
    conflicts = set()
    for field in fields.values():
        if field["status"] == "conflict":
            counts = defaultdict(int)
            for fact in field["findings"]:
                counts[fact["type"]] += 1
            conflicts.update(kind for kind in SINGLE if counts[kind] > 1)
            field["findings"] = [fact for fact in field["findings"]
                                 if fact["type"] not in SINGLE or counts[fact["type"]] == 1]
            if field["findings"]:
                field["status"] = "found"
    found = {}
    eligibility = documents = 0
    previous = previous_doc = ""
    sme_wide = 0
    schedule_context = None
    schedule_rows = 0
    previous_area = None

    def add(kind, value, location):
        key = (kind, tuple(value) if isinstance(value, list) else value)
        if key not in found:
            found[key] = {"type": kind, "value": value, "at": [location]}

    for row, position in _rows(parsed.get("parts", [])):
        at = {"doc": 0, **position}
        # Never use a neighbouring row from another page or HWP section as proof.
        if row == "[열 구분]":
            previous = previous_doc = ""
            eligibility = documents = sme_wide = schedule_rows = 0
            continue
        if (at.get("page"), at.get("section")) != previous_area:
            eligibility = documents = sme_wide = schedule_rows = 0
            previous = previous_doc = ""
        previous_area = (at.get("page"), at.get("section"))
        prior = previous
        pair = prior + " " + row
        previous = row
        if PUBLIC_SECTION_END.match(row):
            eligibility = documents = 0
        if PUBLIC_ELIGIBILITY.match(row):
            eligibility = 45
        if PUBLIC_DOC_HEADER.match(row):
            documents = 28
            eligibility = 0
        # A table heading can occupy separate lines above its time window.
        if re.match(HEADING_PREFIX + r"제안서(?:\s*(?:제출|접수))?\s*$", row):
            schedule_context, schedule_rows = "proposalDeadline", 3
        elif re.match(HEADING_PREFIX + r"(?:전자\s*입찰서|가격\s*입찰서?|입찰서)(?:\s*[(]전자[)])?(?:\s*(?:제출|접수))?\s*$", row):
            schedule_context, schedule_rows = "bidDeadline", 3
        if schedule_rows and re.match(HEADING_PREFIX + r"(?:제출\s*기간|개시\s*및\s*마감|\d{4}[./년 ])", row):
            dates = _dates(row)
            if len(dates) == 2 and dates[0] <= dates[1] and RANGE_SEPARATOR.search(row):
                add(schedule_context, dates[1], at)
        time_labels = r"접수\s*마감\s*일시|개\s*찰\s*일\s*시"
        time_row = pair if re.fullmatch(time_labels, prior) else row
        if re.search(time_labels, time_row) and not re.search(r"접수\s*개시|재입찰|전일까지|동일", time_row):
            dates = _dates(row)
            if len(dates) == 1 and len(dates[0]) > 10:
                add("opening" if re.search(r"개\s*찰\s*일\s*시", time_row) else "bidDeadline", dates[0], at)
        if re.search(r"제출\s*기간.{0,20}입찰서.{0,18}마감\s*일시.{0,8}동일", row):
            bid_times = [value for kind, value in found if kind == "bidDeadline"]
            if len(bid_times) == 1:
                add("proposalDeadline", bid_times[0], at)
        if re.search(r"중기업.{0,15}소기업.{0,12}소상공인\s*확인서", row):
            sme_wide = 3
        if sme_wide and PUBLIC_DUTY.search(row):
            add("companyRequired", "smeWide", at)

        if eligibility:
            for label, pattern in PUBLIC_LAW.items():
                if pattern.search(pair):
                    add("eligibilityRule", label, at)
        if eligibility and not re.search(r"우선\s*조달\s*계약|추정가격.{0,35}(?:미만|이상)|제한\s*경쟁\s*입찰", row) and not PUBLIC_EXCEPTION.search(row):
            continuation = re.search(r"^(?:을|를|로|로서|증명서|확인서|한\s*업체|소\s*지한|지한\s*업체)", row)
            for label, pattern in PUBLIC_CERTIFICATES.items():
                if label == "small" and re.search(r"중\s*소\s*기업\s*확인서", row) and not re.search("소상공인", row):
                    continue
                if (re.search(pattern, row) and PUBLIC_DUTY.search(row) or
                    re.search(pattern, pair) and continuation and PUBLIC_DUTY.search(pair)):
                    add("licenseRequired", label, at)
            for label, pattern in (("sme", r"중\s*소\s*기업\s*확인서"), ("small", PUBLIC_CERTIFICATES["small"])):
                if re.search(pattern, row) and PUBLIC_DUTY.search(row) and (
                    label != "small" or not re.search(r"중\s*소\s*기업\s*확인서", row) or "소상공인" in row
                ):
                    add("companyRequired", label, at)
            if re.search(r"소재지|영업소|본점", pair) and re.search(r"계속|유지|둔\s*(?:자|업체)|소재지.{0,16}업체이어야", row):
                for label in _matching_labels(REGIONS, row):
                    add("regionRequired", label, at)

        if re.search(r"공고일\s*전일|입찰\s*공고일\s*전일", pair) and re.search(r"계약\s*체결일까지", row):
            add("exceptionRule", "winnerMaintainsRegion", at)
        if eligibility and re.search(r"전일까지\s*신청한\s*업체", pair):
            if match := re.search(r"제안서\s*제출일로부터\s*(\d{1,2})\s*일\s*이내", pair):
                add("lateSmeProofDays", int(match[1]), at)
        if re.search(r"3244.{0,50}또는.{0,100}3230|3230.{0,50}또는.{0,100}3244", pair):
            add("industryAlternative", "video", at)
        if eligibility:
            for label, pattern in (("software1468", r"소프트웨어\s*사업자.{0,35}1468"),
                                   ("cleaning1162", r"건물\s*위생\s*관리업.{0,25}1162")):
                if re.search(pattern, row):
                    add("industryRegistration", label, at)
            if PUBLIC_DUTY.search(pair):
                for label, pattern in (("maintenance", r"(?:정보\s*시스템\s*유지관리서비스\s*[:：()]*)\s*8111189901"),
                                       ("cleaning", r"건물\s*청소\s*서비스\s*[(]?\s*세부품명\s*7611150101"),
                                       ("video", r"동영상\s*제작\s*서비스\s*[(]?\s*8213160301")):
                    if re.search(pattern, pair):
                        add("directProduct", label, at)
            if re.search(r"실적", row) and re.search(r"평가|배점|가점|평점", row):
                add("experienceInEvaluation", "scored", at)
            elif re.search(r"유사|동종|동일|최근", row) and re.search(r"실적.{0,40}(?:필수|이상|참가)", row):
                if (m := EXPERIENCE_COUNT.search(row)) and PUBLIC_DUTY.search(row):
                    add("experienceRequired", int(m[1]), at)
            if re.search(r"실적", row) and not re.search(r"가점|배점|평가|점수|예시", row):
                years = EXPERIENCE.search(row)
                count = EXPERIENCE_COUNT.search(row)
                scopes = ("정보시스템 유지보수", "영상 제작", "건물 청소", "학교급식", "교육 운영")
                scope = next((name for name in scopes if name.replace(" ", "") in row.replace(" ", "")), None)
                if scope and years and count and PUBLIC_DUTY.search(row):
                    add("experienceComparable", [scope, int(years[1]), int(count[1])], at)
        if re.search(r"(?:제조사|공급사).{0,45}기술\s*지원\s*확약서.{0,15}제출|"
                     r"물품\s*공급\s*또는\s*기술\s*지원\s*협약\s*(?:서|제품)", row):
            add("technicalSupportProof", "manufacturer", at)
        if "심사" in pair and (score := re.search(r"종합\s*평점\s*(\d{1,3})\s*점\s*이상", row)):
            add("awardThreshold", int(score[1]), at)

        for label in _matching_labels(PUBLIC_TASKS, row):
            if label not in {"technicalSupport", "cleaningWaste"} or re.search(
                r"업무|과업|계약상대자|조치|수거|실시|점검\s*(?:결과|일정|을|은)", row
            ):
                add("task", label, at)
        if re.search(r"기존\s*(?:시스템|설비).{0,32}(?:안정|운영)", row):
            add("workPurpose", "stableOperation", at)
        if re.search(r"조리\s*종사원", row) and re.search(r"(?:시급|생활임금).{0,45}([\d,]+)\s*원", row):
            m = re.search(r"([\d,]+)\s*원\s*\)?\s*이상", row)
            if m:
                add("staffMinimumWage", int(m[1].replace(",", "")), at)
        role = next(_matching_labels({"cook": r"조리\s*(?:사|원|종사원)", "manager": r"총괄\s*(?:관리|책임|담당)자",
                                     "technician": r"기술\s*인력|유지\s*보수\s*인력"}, row), None)
        role_duty = re.search(r"배치|투입|필수", row) and PUBLIC_DUTY.search(row)
        if role and role_duty and (m := re.search(r"(\d{1,2})\s*(?:명|인)\s*이상", row)):
            add("roleMinimum", [role, int(m[1])], at)
        if role and role_duty and (m := re.search(r"경력.{0,12}?(\d{1,2})\s*년\s*이상", row)):
            add("roleExperience", [role, int(m[1])], at)
        if re.search(r"조리사\s*자격증.{0,75}(?:인력\s*수|면허증)", row) and (
            m := re.search(r"(\d{1,2})\s*명\s*이상\s*(\d{1,2})\s*(?:점)?\s*$", row)
        ):
            add("roleScoring", ["cook", int(m[1]), int(m[2])], at)

        # Numbered items immediately below a submission heading carry their own context.
        document_list_item = documents and (PUBLIC_LIST.match(row) or
            re.search(r"^\s*재무\s*제표.{0,16}증명원", row) and PUBLIC_LIST.match(previous_doc))
        if document_list_item or EXPLICIT_DOCUMENT_DUTY.search(row):
            names = list(_matching_labels(PUBLIC_DOCUMENTS, row))
            if "priceProposal" in names and not re.search(r"규격\s*\(?제안서|별도로\s*제안서", row):
                names = [name for name in names if name != "proposal"]
            conditional = CONDITIONAL_DOCUMENT.search(row) or any(name in {"agent", "employment"} for name in names)
            for name in names:
                if name == "pledge" and not document_list_item:
                    if re.search(r"낙찰자.{0,38}계약\s*체결\s*시", row) and re.search(r"(?:서약서).{0,15}제출", row):
                        add("conditionalDocument", name, at)
                    continue
                if not conditional:
                    add("requiredDocument", name, at)
                elif re.search(r"대리인|해당|경우|선택", row) or name in {"agent", "employment"}:
                    add("optionalDocument" if "선택" in row else "conditionalDocument", name, at)
            if "proposal" in names and (m := re.search(r"제안서\s*(\d{1,2})\s*부", row)) and not conditional:
                add("proposalCopies", int(m[1]), at)
        if re.search(r"제안서.{0,36}(?:본교|직접|방문).{0,12}제출", row):
            add("proposalMethod", "visit", at)
        if re.search(r"e[-‑–]?\s*발주\s*시스템.{0,65}제출", pair, re.IGNORECASE):
            add("proposalMethod", "efiling", at)
        if re.search(r"가격\s*입찰서.{0,38}(?:G2B|나라장터)", row, re.IGNORECASE):
            add("priceMethod", "g2b", at)
        if re.search(r"제안(?:서|자료|서류).{0,36}PDF\s*파일.{0,12}형식", row, re.IGNORECASE):
            add("submissionFormat", "pdf", at)
        if re.search(r"최고\s*점수.{0,18}최저\s*점수.{0,18}제외", row):
            add("evaluationRule", "dropExtremes", at)
        if re.search(r"급식.{0,36}(?:인원|일수).{0,90}금액.{0,12}조정", row):
            add("risk", "variableMeals", at)
        if re.search(r"제안서.{0,25}가격\s*입찰서.{0,24}동시에.{0,24}제출하지.{0,24}무효", row):
            add("risk", "missingInvalid", at)

        eligibility = max(0, eligibility - 1)
        documents = max(0, documents - 1)
        sme_wide = max(0, sme_wide - 1)
        schedule_rows = max(0, schedule_rows - 1)
        previous_doc = row if documents else ""
    if ("conditionalDocument", "pledge") in found and ("requiredDocument", "pledge") not in found:
        fields["documents"]["findings"] = [fact for fact in fields["documents"]["findings"]
                                             if (fact["type"], fact["value"]) != ("requiredDocument", "pledge")]
    fields["typed"] = {"status": "found", "findings": list(found.values()), "conflicts": sorted(conflicts)}
    return fields
