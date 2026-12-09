"""Prepare a Pages update using the current public data without a collection run."""

import argparse
import json
from pathlib import Path

from collect_attachments import _write_json, write_ai_index
from collect_bids import load_published


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dest", type=Path)
    destination = parser.parse_args().dest

    bids, attachments, requirements = (load_published(name) for name in ("bids.json", "attachments.json", "requirements.json"))
    collected = bids.get("collectedAt")
    if (not collected or not isinstance(bids.get("notices"), list) or
            any(index.get("collectedAt") != collected or not isinstance(index.get("notices"), dict)
                for index in (attachments, requirements))):
        raise SystemExit("공개 공고와 첨부·요건 자료의 수집 시점이 일치하지 않아 배포를 중단했습니다.")

    for name, data in (("bids.json", bids), ("attachments.json", attachments), ("requirements.json", requirements)):
        _write_json(destination / name, json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    write_ai_index(destination / "ai-index", bids, attachments["notices"])
    print(f"기존 수집본 {collected}의 공고 {len(bids['notices']):,}건을 재사용했습니다.")


if __name__ == "__main__":
    main()
