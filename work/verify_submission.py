"""Verify bundled samples, process comparisons, or worksheet evidence offline."""
import argparse
import csv
import hashlib
from http.server import ThreadingHTTPServer
import io
import json
from pathlib import Path
import platform
import re
import sys

if sys.version_info < (3, 10):
    sys.stderr.write("VMObserve 需要 Python 3.10 或更高版本，当前为 Python %d.%d.%d。\n" % sys.version_info[:3])
    raise SystemExit(1)

from threading import Thread
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, build_opener

WORK = Path(__file__).resolve().parent
# The bundled Windows Python uses an isolated ._pth and omits the script directory.
if str(WORK) not in sys.path:
    sys.path.insert(0, str(WORK))

from vmobserve.common import digest
from vmobserve.export import PROCESS_EVIDENCE_SCHEMA, demand_process_evidence
from vmobserve.group3 import DEMAND_PHASES
from vmobserve.replay import load_run, safe_child
from vmobserve.server import Workbench, handler_for
from vmobserve.smaps import parse_mappings
from vmobserve.student import compare_student_runs, verify_student_run

EXAMPLES = WORK.parent / "examples"
RECORD_ROOTS = (EXAMPLES, WORK / "runs", WORK / "openeuler-vm" / "guest-runs")
BASELINE = "20261118T013159.221864Z"
PAIRED = ("20261120T120355.446473Z", "20261120T113225.827429Z")
PROCESS_PAIRED = {"allow": "20261125T110630.221939Z", "disable": "20261125T110657.478995Z"}
OPENEULER_PROCESS_PAIRED = {"allow": "20261126T111928.837850Z", "disable": "20261126T112012.869310Z"}
COW_PAGEMAP = "20261126T123621.058829Z"
DEMAND_PAGEMAP = "20261126T124107.942264Z"
THP_PAGEMAP = "20261203T120213.644315Z"
REPORT_HASHES = {
    BASELINE: "7471631ce89130bfcf0caef4bacb0ef6de291ce11405d17279d76ac922c880a8",
    PAIRED[0]: "53118ce1664fbc55b7884aac42794065de71a22cee14cd39649b319ec4f9fea0",
    PAIRED[1]: "9d7aa036cd908c7bbd110dc8f4755a594486e0a07d4073a2be3d43bcd5f9110e",
    PROCESS_PAIRED["allow"]: "b36c7e88bfa7f64e7c7013c26f5a3c9961e476a36cb0d90f2a60b942bea5c525",
    PROCESS_PAIRED["disable"]: "7ece2455ac84c941f6a8eb2ae8b1b4c4c3635060987c8e1570cb2737202123ff",
    OPENEULER_PROCESS_PAIRED["allow"]: "24f2a4f0a1e60358e5c7ee0b62c5119835090b566b7a53e3f42e3b9be90b8859",
    OPENEULER_PROCESS_PAIRED["disable"]: "ca0eedb69eb4809148aae0609c1f2f9c2dc1de613d1feb8e98b0bee36b95185f",
    COW_PAGEMAP: "38098ba44d0815b58cd3027571d38b3bdb5330d19cb69a7f8ab58d7773d708eb",
    DEMAND_PAGEMAP: "66e00ca6c8098178071c1ca3b27e97100f15e8582c8e87f87de5348d9b02be93",
    THP_PAGEMAP: "d085266e78735cad82cfc394ab7710e9a66c12d8fedb8b4f0a7d16592c3222c6",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def report_for(get, run):
    report = json.loads(get("report", run))
    require(report["run_id"] == run and report["data_origin"] == "real_execution"
            and report["original_report_sha256"] == REPORT_HASHES[run],
            f"{run}: bundled report identity or SHA-256 mismatch")
    integrity = report["integrity"]
    reason = (integrity.get("errors") or [integrity["status"]])[0]
    require(integrity["status"] == "verified", f"{run}: {reason}")
    return report


def raw_mappings(raw, phase):
    pattern = rf"^BEGIN phase={phase} [^\n]+\n(.*?)^END\s*$"
    snapshots = re.findall(pattern, raw.decode(), re.M | re.S)
    require(len(snapshots) == 1, f"{phase}: expected one smaps snapshot")
    return parse_mappings(snapshots[0])


def verify_sequence(get):
    report = report_for(get, BASELINE)
    case = next(item for item in report["cases"] if item["id"] == "sequence-1")
    require(case["validation"]["status"] == "passed", "sequence-1 did not pass validation")
    phase = "alloc_1MiB"
    sample = next(row for row in case["data"]["samples"] if row["phase"] == phase)
    blocks = [(int(block["address"], 16), block["requested_bytes"]) for block in sample["blocks"]]
    raw = get("evidence", BASELINE, case=case["id"], kind="smaps")
    mappings = [mapping for mapping in raw_mappings(raw, phase) if any(
        int(mapping["start"], 16) < address + size and address < int(mapping["end"], 16)
        for address, size in blocks)]
    rss = [mapping["rss_kib"] for mapping in mappings]
    require(sorted(rss) == [4, 12] and sum(rss) == sample["related_rss_kib"],
            f"sequence-1 {phase}: raw VMA RSS and replay disagree")
    html = get("export", BASELINE, format="html").decode()
    require(f"<td>sequence-1</td><td>{phase}</td><td>parent</td>"
            "<td>相关 VMA 去重合计</td><td>16</td>" in html,
            "sequence-1 HTML is missing the deduplicated RSS")
    return {"run_id": BASELINE, "report_sha256": REPORT_HASHES[BASELINE],
            "case_id": case["id"], "phase": phase, "vma_rss_kib": rss, "rss_kib": sum(rss)}


def csv_rows(payload):
    return list(csv.DictReader(io.StringIO(payload.decode("utf-8-sig"))))


def checked_pages(get, run, case_id, expected_distro="openEuler"):
    report = report_for(get, run)
    case = next(c for c in report["cases"] if c["id"] == case_id)
    require((not expected_distro or report["environment"]["distribution"]["ID"] == expected_distro)
            and case["validation"]["status"] == "passed", f"{run}: expected a validated {expected_distro or 'Linux'} case")
    raw = [json.loads(line) for line in get("evidence", run, case=case_id, kind="jsonl").splitlines()]
    events = {(e["phase"], e["role"]): e for e in raw if e["kind"] == "pagemap"}
    stages = {}
    for sample in case["data"]["samples"]:
        key = sample["phase"], sample["role"]
        event = events[key]
        require(event["entries"] == sample["pagemap"]["entries"], f"{run} {key}: replay differs from pagemap JSONL")
        stages[key] = {e["page_index"]: e for e in event["entries"]}
    return stages


def verify_pagemap(get):
    cow = checked_pages(get, COW_PAGEMAP, "baseline-16MiB-1")
    split = {}
    for phase in ("fork_shared", "child_write"):
        parent, child = cow[phase, "parent"], cow[phase, "child"]
        require(parent.keys() == child.keys() == set(range(8)), f"{phase}: expected eight paired pages")
        split[phase] = []
        for idx in sorted(parent):
            p, c = parent[idx], child[idx]
            require(p["vaddr"] == c["vaddr"] and p["present"] and c["present"] and p["pfn"] and c["pfn"],
                    f"{phase}: page {idx} lacks paired visible PFNs")
            if p["pfn"] != c["pfn"]:
                split[phase].append(idx)
    require(split["fork_shared"] == [] and split["child_write"] == [0, 4], "unexpected COW PFN transitions")
    demand = checked_pages(get, DEMAND_PAGEMAP, "demand512-1")
    before, after = (demand[phase, "parent"][1] for phase in ("allocated", "write_quarter"))
    require(before["vaddr"] == after["vaddr"] and before["present"] is False and after["present"] is True,
            "demand page 1: expected Present 0 to 1 at the same address")
    thp_off = checked_pages(get, THP_PAGEMAP, "thp-sparse-off-1", expected_distro="ubuntu")["after_write", "parent"]
    thp_on = checked_pages(get, THP_PAGEMAP, "thp-sparse-on-1", expected_distro="ubuntu")["after_write", "parent"]
    collateral = [idx for idx in sorted(thp_on)
                  if thp_on[idx]["expected_written"] is False and thp_on[idx]["present"] is True
                  and thp_off[idx]["present"] is False]
    require(collateral == [1, 256, 511, 513], "THP sparse: expected four collateral resident neighbors")
    base0 = int(thp_on[0]["pfn"], 16)
    base1 = int(thp_on[512]["pfn"], 16)
    require(base0 % 512 == 0 and base1 % 512 == 0
            and all(int(thp_on[idx]["pfn"], 16) == base0 + idx for idx in (0, 1, 256, 511))
            and int(thp_on[513]["pfn"], 16) == base1 + 1,
            "THP sparse: expected 2 MiB-aligned contiguous PFNs")
    return {"cow": {"run_id": COW_PAGEMAP, "report_sha256": REPORT_HASHES[COW_PAGEMAP],
                    "fork_shared_count": len(cow["fork_shared", "parent"]), "split_after_write": split["child_write"]},
            "demand": {"run_id": DEMAND_PAGEMAP, "report_sha256": REPORT_HASHES[DEMAND_PAGEMAP],
                       "page_index": 1, "vaddr": after["vaddr"], "present": [before["present"], after["present"]]},
            "thp": {"run_id": THP_PAGEMAP, "report_sha256": REPORT_HASHES[THP_PAGEMAP],
                    "execution_context": "wsl2", "collateral_neighbors": collateral,
                    "contiguous_2mib_blocks": [hex(base0), hex(base1)]}}


def verify_demand(get, run, process=None):
    report = report_for(get, run)
    general = {(r["case_id"], r["phase"]): r for r in csv_rows(get("export", run, format="csv"))}
    expected_order = [(phase, advice) for phase in DEMAND_PHASES for advice in ("off", "on")]
    cases = {case["id"]: case for case in report["cases"]}
    quarter = "write_quarter"
    count = 0
    for repeat in range(1, 4):
        rows = csv_rows(get("export", run, format="demand-pair-csv", case=f"demand512-thp-on-{repeat}"))
        require([(r["phase"], r["thp_advice"]) for r in rows] == expected_order,
                f"{run} repeat {repeat}: unexpected phase or policy order")
        for row in rows:
            phase, advice = row["phase"], row["thp_advice"]
            case_id = f"demand512-thp-{advice}-{repeat}"
            label = f"{run} {case_id} {phase}"
            require(row["case_id"] == case_id and row["repeat"] == str(repeat)
                    and row["report_sha256"] == REPORT_HASHES[run], f"{label}: CSV identity mismatch")
            other = general[case_id, phase]
            for paired, ordinary in (("written_positions", "written_positions"), ("rss_kib", "rss_kib"),
                                     ("anon_huge_kib", "huge_kib"), ("process_minor_delta", "action_minor")):
                require(row[paired] == other[ordinary], f"{label}: CSV fields disagree on {paired}")
            if phase in ("before_alloc", "freed"):
                require(not row["rss_kib"] and not row["anon_huge_kib"],
                        f"{label}: absent mapping must have empty readings")
            if phase == "freed":
                require(not row["written_positions"] and row["process_minor_delta"].isdigit(),
                        f"{label}: release count and process faults were conflated")
            if phase != quarter:
                continue
            require(cases[case_id]["validation"]["status"] == "passed", f"{label}: validation failed")
            raw = get("evidence", run, case=case_id, kind="smaps")
            require(hashlib.sha256(raw).hexdigest() == row["smaps_sha256"],
                    f"{label}: original smaps hash differs from CSV")
            events = [json.loads(line) for line in get("evidence", run, case=case_id, kind="jsonl").splitlines()]
            policy = next(event for event in events if event["kind"] == "policy")
            require(policy["result"] == 0, f"{label}: madvise did not succeed")
            if process:
                condition = next(event for event in events if event["kind"] == "condition")
                disabled = int(process == "disable")
                require(condition["process_thp"] == process and condition["process_thp_disabled"] == disabled
                        and row["process_thp"] == process and row["process_thp_disabled"] == str(disabled),
                        f"{label}: process THP readback differs from the expected setting")
            sample = next(event for event in events if event["kind"] == "sample" and event["phase"] == quarter)
            address = int(sample["address"], 16)
            vma = next(m for m in raw_mappings(raw, quarter) if int(m["start"], 16) <= address < int(m["end"], 16))
            observed = sample["count"], vma["rss_kib"], vma["huge_kib"], sample["action_minor"]
            uses_huge_pages = advice == "on" and process != "disable"
            expected = (32768, 131072, 131072, 64) if uses_huge_pages else (32768, 131072, 0, 32768)
            exported = tuple(int(row[key]) for key in
                             ("written_positions", "rss_kib", "anon_huge_kib", "process_minor_delta"))
            require(observed == expected == exported, f"{label}: raw observations and CSV disagree")
        count += len(rows)
    return {"run_id": run, "report_sha256": REPORT_HASHES[run],
            "execution_context": report["environment"]["execution_context"], "paired_rows_checked": count,
            "phase_checked_against_raw": quarter, "process_thp": process, "madvise_result": 0,
            "off": {"rss_kib": 131072, "anon_huge_kib": 0, "process_minor_delta": 32768},
            "on": {"rss_kib": 131072, "anon_huge_kib": 0 if process == "disable" else 131072,
                   "process_minor_delta": 32768 if process == "disable" else 64}}


def verify_process_controls(get, pair):
    allow, disable = [report_for(get, run) for run in pair.values()]
    for key in ("kernel", "machine", "execution_context", "page_bytes", "thp_enabled", "thp_defrag",
                "thp_sizes", "pmd_size", "allocator_environment"):
        require(allow["environment"].get(key) == disable["environment"].get(key),
                f"process controls: environment differed for {key}")
    for path in ("proj5-course/group3_demand.c", "proj5-course/group3_snapshot.h"):
        require(allow["sources"][path] == disable["sources"][path],
                f"process controls: probe source differed for {path}")
    params = {"other": "example--" + pair["disable"], "repeat": 3, "download": 1}
    for phase in ("write_quarter", "freed"):
        evidence = json.loads(get("demand-process-comparison", pair["allow"], phase=phase, **params))
        cases = evidence["cases"]
        require([row["run_id"] for row in cases] == list(pair.values())
                and evidence["phase"] == phase and evidence["repeat"] == 3,
                "process evidence export points to the wrong run or stage")
        expected = [(131072, 131072), (131072, 0)] if phase == "write_quarter" else [(None, None)] * 2
        require([(row["rss_kib"], row["huge_kib"]) for row in cases] == expected,
                "process evidence export disagrees with the replay")
        for row in cases:
            require(row["report_sha256"] == REPORT_HASHES[row["run_id"]], "process evidence report hash mismatch")
            for kind, artifact in row["artifacts"].items():
                raw = get("evidence", row["run_id"], case=row["case_id"], kind=kind)
                require(hashlib.sha256(raw).hexdigest() == artifact["sha256"],
                        f"{row['case_id']}: {kind} hash mismatch in process evidence export")
    return [verify_demand(get, run, mode) for mode, run in pair.items()]


def unique_json_object(pairs):
    value = dict(pairs)
    require(len(value) == len(pairs), "comparison file contains duplicate JSON fields")
    return value


def valid_run_name(name):
    return isinstance(name, str) and name not in ("", ".", "..") and not any(ch in name for ch in "/\\:")


def find_original_report(run, expected, roots, alias):
    require(valid_run_name(run) and valid_run_name(alias), "invalid run id or directory alias in comparison file")
    failed_integrity = None
    for root in roots:
        candidates = [Path(root)] if safe_child(root, "report.json").is_file() else [
            safe_child(root, name) for name in dict.fromkeys((run, alias))
        ]
        for candidate in candidates:
            path = safe_child(candidate, "report.json")
            if not path.is_file() or digest(path) != expected:
                continue
            report = load_run(candidate)
            if report["original_report_sha256"] == expected and report["run_id"] == run:
                if report["integrity"]["status"] == "verified":
                    return report
                failures = report["integrity"]["errors"]
                failed_integrity = failures[0] if failures else "original archive integrity did not pass"
    reason = failed_integrity or "no matching original report SHA-256 in the record directories"
    raise ValueError(f"{run}: {reason}")


def verify_process_file(path, roots):
    saved = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_json_object)
    require(isinstance(saved, dict) and saved.get("schema_version") == PROCESS_EVIDENCE_SCHEMA,
            "unsupported process comparison file")
    cases = saved.get("cases")
    repeat, phase = saved.get("repeat"), saved.get("phase")
    require(isinstance(cases, list) and len(cases) == 2 and type(repeat) is int and phase in DEMAND_PHASES,
            "comparison file must specify two cases, one repeat and one phase")
    ids, reports = [], []
    for row in cases:
        require(isinstance(row, dict) and isinstance(row.get("record_id"), str),
                "comparison case is missing its record id")
        name, sep, alias = row["record_id"].partition("--")
        require(name and sep and alias, "invalid record id in comparison file")
        run = row.get("run_id")
        sha = row.get("report_sha256")
        require(isinstance(sha, str) and re.fullmatch("[0-9a-f]{64}", sha), "invalid original report SHA-256")
        ids.append(row["record_id"])
        reports.append(find_original_report(run, sha, roots, alias))
    rebuilt = demand_process_evidence(ids, reports, repeat, phase)

    # JSON can be reformatted, but numeric zero and boolean false must stay distinct.
    def canonical(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

    def changed_fields(left, right):
        return [key for key in sorted(set(left) | set(right))
                if key not in left or key not in right or canonical(left[key]) != canonical(right[key])]

    different = changed_fields(saved, rebuilt)
    if "cases" in different:
        different.remove("cases")
        for index, (left, right) in enumerate(zip(saved["cases"], rebuilt["cases"]), 1):
            different.extend(f"cases[{index}].{key}" for key in changed_fields(left, right))
    if different:
        raise ValueError("comparison file differs from the rebuilt evidence: " + ", ".join(different))
    return {"status": "passed", "mode": "downloaded_evidence", "phase": phase, "repeat": repeat,
            "runs": [{"run_id": row["run_id"], "case_id": row["case_id"], "report_sha256": row["report_sha256"]}
                     for row in rebuilt["cases"]]}


def verified_worksheet_page(case, phase, claimed, label):
    """Re-read the actual page; neither a reported page number nor a true/1 match suffices."""
    require(case["suite"] == "demand512" and not case["parameters"].get("thp_advice")
            and phase in ("allocated", "write_quarter", "write_half", "write_all")
            and isinstance(claimed, dict) and type(claimed.get("page_index")) is int,
            f"{label}: invalid tracked page")
    anchor = None
    for sample in case["data"]["samples"]:
        pm = sample.get("pagemap") or {}
        entries = pm.get("entries", []) if pm.get("status") == "available" and sample.get("mapping_present") else []
        if entries and anchor is None:
            anchor = entries
        if sample["phase"] == phase:
            break
    else:
        raise ValueError(f"{label}: tracked page stage missing")
    index = claimed["page_index"]
    selected = [e for e in entries if e["page_index"] == index]
    original = [e for e in anchor or [] if e["page_index"] == index]
    require(len(selected) == len(original) == 1 and selected[0]["vaddr"] == original[0]["vaddr"],
            f"{label}: tracked page missing or address changed")
    actual = {field: selected[0][field] for field in ("page_index", "vaddr", "present", "swapped", "expected_written")}
    require(claimed == actual and all(type(claimed[k]) is type(v) for k, v in actual.items()),
            f"{label}: tracked page reading mismatch")
    return actual


def verify_worksheet_file(path, roots):
    notes = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_json_object)
    require(isinstance(notes, dict) and notes.get("schema_version") in
            ("vmobserve.worksheet/v1", "vmobserve.worksheet-backup/v1"), "unsupported worksheet file")
    backup = notes["schema_version"] == "vmobserve.worksheet-backup/v1"
    records = notes.get("records")
    require(isinstance(records, list), "worksheet records must be a list")
    reports = {}
    verified = []

    def check(evidence, label):
        require(isinstance(evidence, dict), f"{label}: missing evidence binding")
        run = evidence.get("run_id")
        sha = evidence.get("report_sha256")
        require(valid_run_name(run) and isinstance(sha, str) and re.fullmatch("[0-9a-f]{64}", sha),
                f"{label}: invalid run id or report SHA-256")
        record_id = evidence.get("selected_record")
        alias = record_id.partition("--")[2] if isinstance(record_id, str) else run
        key = (run, sha)
        if key not in reports:
            reports[key] = find_original_report(run, sha, roots, alias or run)
        report = reports[key]
        require(report.get("data_origin") == "real_execution", f"{label}: original record is not a real execution")

        case_id = evidence.get("case_id")
        matches = [case for case in report["cases"] if case.get("id") == case_id]
        require(isinstance(case_id, str) and len(matches) == 1, f"{label}: case id not found or ambiguous")
        case = matches[0]
        require(case.get("suite") in ("course", "demand512") and case.get("integrity") == "verified"
                and case["validation"]["status"] in ("passed", "deviation"),
                f"{label}: selected case has no verified worksheet measurements")
        params = case["parameters"]
        condition = case["data"]["condition"]
        metadata = {"repeat": params.get("repeat"),
                    "requested_kib": params.get("requested_kib"),
                    "course_code": params.get("course_code", condition.get("course_code"))}
        if metadata["requested_kib"] is None:
            metadata["requested_kib"] = condition["bytes"] / 1024
        for field, expected in metadata.items():
            if field in evidence:
                claimed = evidence[field]
                require(type(claimed) is not bool and claimed == expected, f"{label}: {field} mismatch")
        if metadata["course_code"] == "student":
            require(report.get("student_contract", {}).get("status") == "passed",
                    f"{label}: student contract did not pass")
            require(case["validation"]["status"] == "passed",
                    f"{label}: student measurement checks did not pass")
        if "source_sha256" in evidence:
            require(evidence["source_sha256"] == report["sources"], f"{label}: source hashes mismatch")

        phase = evidence.get("phase")
        samples = case["data"]["samples"]
        require(samples, f"{label}: case has no recorded stages")
        row = {"binding": label, "run_id": run, "report_sha256": sha, "case_id": case_id,
               "phase": phase, "case_validation": case["validation"]["status"], "sample_count": len(samples)}
        if phase is not None:
            matched = [sample for sample in samples if sample.get("phase") == phase]
            require(isinstance(phase, str) and len(matched) == 1, f"{label}: stage not found or ambiguous")
            sample = matched[0]
            row["stage_readings"] = {
                "rss_kib": sample.get("rss_kib") if sample.get("mapping_present") else None,
                "action_minor": sample.get("action_minor"),
                "action_major": sample.get("action_major")}
        if "tracked_page" in evidence:
            row["tracked_page"] = verified_worksheet_page(case, phase, evidence["tracked_page"], label)
        if "selected_page_index" in evidence:
            index = evidence["selected_page_index"]
            require("tracked_page" not in evidence and type(index) is int and index >= 0
                    and case["suite"] == "demand512" and not params.get("thp_advice"),
                    f"{label}: invalid page selection")
        return row

    for index, note in enumerate(records, 1):
        require(isinstance(note, dict), f"record {index}: expected an object")
        verified.append(check(note.get("evidence"), f"record {index}"))
    draft = notes.get("draft_selected_evidence")
    if draft is not None:
        verified.append(check(draft, "draft"))
    require(backup or "other_drafts" not in notes, "unexpected worksheet backup drafts")
    other_drafts = notes.get("other_drafts") if backup else {}
    require(isinstance(other_drafts, dict) and len(other_drafts) <= 9999, "invalid worksheet backup drafts")
    drafts_without_evidence = 0

    def draft_identity(value):
        if value is None:
            return None
        key = [value["report_sha256"], value["case_id"]]
        page = value.get("tracked_page", {}).get("page_index", value.get("selected_page_index"))
        return key if page is None else key + [page]

    seen_drafts = {tuple(draft_identity(draft) or ())}
    for index, (key, entry) in enumerate(other_drafts.items(), 1):
        label = f"backup draft {index}"
        require(isinstance(entry, dict) and "evidence" in entry, f"{label}: invalid draft")
        identity = None
        if key != "unbound":
            require(key.startswith("evidence:"), f"{label}: invalid draft identity")
            try:
                identity = json.loads(key[len("evidence:"):])
            except json.JSONDecodeError as exc:
                raise ValueError(f"{label}: invalid draft identity") from exc
            require(isinstance(identity, list) and (len(identity) == 2 or
                    (len(identity) == 3 and type(identity[2]) is int and identity[2] >= 0))
                    and isinstance(identity[0], str) and re.fullmatch("[0-9a-f]{64}", identity[0])
                    and valid_run_name(identity[1]), f"{label}: invalid draft identity")
        evidence = entry["evidence"]
        if evidence is None:
            require(identity is None or len(identity) == 2, f"{label}: invalid draft identity")
            drafts_without_evidence += 1
        else:
            row = check(evidence, label)
            expected = draft_identity(evidence)
            # Older backups used a case-only key even for a selected page.
            require(identity == expected or identity == expected[:2], f"{label}: draft identity mismatch")
            identity = expected
            require(entry.get("phase") == (row["phase"] or ""), f"{label}: draft stage mismatch")
            verified.append(row)
        key_tuple = tuple(identity or ())
        require(key_tuple not in seen_drafts, f"{label}: repeats the current draft or another draft")
        seen_drafts.add(key_tuple)

    require(verified, "worksheet has no evidence bindings to verify")
    result = {"schema_version": "vmobserve.worksheet-verification/v1", "status": "passed",
              "scope": "evidence_binding", "bindings": verified}
    if other_drafts:
        result["drafts_without_evidence"] = drafts_without_evidence
    return result


def verify_bundled():
    handler = handler_for(Workbench("local", {"example": EXAMPLES}))
    handler.log_message = lambda *_: None
    opener = build_opener(ProxyHandler({}))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def get(route, run, **params):
            query = urlencode({"id": f"example--{run}", **params})
            try:
                with opener.open(f"http://127.0.0.1:{server.server_port}/api/{route}?{query}", timeout=10) as response:
                    return response.read()
            except HTTPError as exc:
                with exc:
                    detail = exc.read().decode("utf-8", errors="replace")
                raise ValueError(f"{run} {route}: HTTP {exc.code} {detail}") from exc

        try:
            result = {"status": "passed", "mode": "historical_replay", "host": platform.system(),
                      "python": platform.python_version(), "sequence": verify_sequence(get),
                      "demand": [verify_demand(get, run) for run in PAIRED],
                      "process_demand": verify_process_controls(get, PROCESS_PAIRED),
                      "openeuler_process_demand": verify_process_controls(get, OPENEULER_PROCESS_PAIRED),
                      "pagemap": verify_pagemap(get)}
        except (OSError, ValueError, KeyError, StopIteration) as exc:
            print(f"Verification failed: {exc}", file=sys.stderr)
            return 1
        finally:
            server.shutdown()
            thread.join()
    print(json.dumps(result, indent=2))
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--process-evidence", type=Path, help="downloaded process comparison JSON to recheck offline")
    mode.add_argument("--worksheet", type=Path, help="verify evidence bindings in exported worksheet notes")
    mode.add_argument("--student-run", type=Path, action="append", default=[],
                      help="verify one student run directory, or compare two verified runs")
    parser.add_argument("--records", type=Path, action="append", default=[],
                        help="additional original run directory or its parent; may be repeated")
    args = parser.parse_args(argv)
    if args.student_run:
        if args.records or len(args.student_run) > 2:
            parser.error("--student-run accepts one or two directories by itself")
        try:
            runs = [verify_student_run(path) for path in args.student_run]
        except (OSError, ValueError, KeyError, TypeError, StopIteration) as exc:
            print(f"Student verification failed: {exc}", file=sys.stderr)
            return 1
        receipt = {"schema_version": "vmobserve.student-acceptance/v1", "status": "passed",
                   "mode": "historical_replay", "runs": runs}
        if len(runs) == 2:
            receipt["comparison"] = compare_student_runs(*runs)
        print(json.dumps(receipt, indent=2))
        return 0
    if args.process_evidence is None and args.worksheet is None:
        if args.records:
            parser.error("--records requires --process-evidence or --worksheet")
        return verify_bundled()
    missing_records = [path for path in args.records if not path.exists()]
    if missing_records:
        print(f"Verification failed: record directory does not exist: {missing_records[0]}", file=sys.stderr)
        return 1
    roots = (*args.records, *RECORD_ROOTS)
    try:
        result = (verify_worksheet_file(args.worksheet, roots) if args.worksheet is not None
                  else verify_process_file(args.process_evidence, roots))
    except (OSError, ValueError, KeyError, TypeError, StopIteration) as exc:
        print(f"Verification failed: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
