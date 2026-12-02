"""Read-only reconstruction. Never execute saved source or trust cached diagnoses."""
import copy
import hashlib
import json
from pathlib import Path

from . import SCHEMA_VERSION
from .common import digest, read_json, timestamp
from .diagnosis import diagnose
from .evidence import parse_case, validate_measurements
from .student import CONTRACT_LOG, contract_checks


def safe_child(root, relative):
    root = Path(root).resolve()
    path = (root / relative).resolve()
    if not path.is_relative_to(root) or path == root:
        raise ValueError("artifact path escapes its run directory")
    return path


def validate_manifest(report):
    """Check the containers used by the catalog, replay and raw evidence viewer."""
    if not isinstance(report, dict):
        raise ValueError("report.json must contain a JSON object")
    for field in ("sources", "artifacts", "environment"):
        if field in report and not isinstance(report[field], dict):
            raise ValueError(f"report.json: {field} must be an object")
    if "schema_version" not in report:
        if type(report.get("completed")) is not bool:
            raise ValueError("report.json: unrecognized legacy report")
        return report
    if report["schema_version"] != SCHEMA_VERSION:
        raise ValueError("unsupported result schema")
    if report.get("student_contract") is not None and not isinstance(report["student_contract"], dict):
        raise ValueError("report.json: student_contract must be an object")
    if not isinstance(report.get("cases"), list):
        raise ValueError("report.json: cases must be a list")
    for case in report["cases"]:
        if (not isinstance(case, dict) or not isinstance(case.get("id"), str)
                or ("suite" in case and not isinstance(case["suite"], str))
                or not isinstance(case.get("parameters", {}), dict)):
            raise ValueError("report.json: invalid case metadata")
        artifacts = case.get("artifacts", {})
        if not isinstance(artifacts, dict) or not all(isinstance(path, str) for path in artifacts.values()):
            raise ValueError("report.json: invalid case artifacts")
    return report


def read_hashed_report(directory):
    payload = safe_child(directory, "report.json").read_bytes()
    return validate_manifest(json.loads(payload.decode("utf-8"))), hashlib.sha256(payload).hexdigest()


def legacy_report(root, old):
    """Explicit adapter for the initial 18-case format, preserving original files."""
    report = {"schema_version": SCHEMA_VERSION, "original_schema": "legacy-unversioned",
              "run_id": root.name, "data_origin": "real_execution", "view_mode": "historical_replay",
              "status": "completed" if old.get("completed") else "failed", "environment": old.get("environment", {}),
              "sources": old.get("sources", {}), "artifacts": {}, "cases": [], "related_run": None,
              "scope": "Historical mechanism/function evidence; not a performance benchmark."}
    for suite, folder in (("baseline", "proj5-memory-pilot"), ("thp", "proj5-round2")):
        names = [(f"{m}MiB-run{r}", {"mib": m, "repeat": r}) for m in (16, 64) for r in (1, 2, 3)] if suite == "baseline" else [
            (f"{p}-{mode}-{r}", {"pattern": p, "thp": mode, "repeat": r}) for p in ("sparse", "full") for mode in ("off", "on") for r in (1, 2, 3)]
        for name, params in names:
            report["cases"].append({"id": f"{suite}-{name}", "suite": suite, "parameters": params,
                                    "status": "completed" if old.get("completed") else "failed",
                                    "artifacts": {"jsonl": f"{folder}/results/{name}.jsonl", "smaps": f"{folder}/results/{name}.smaps.txt"}})
    return report


def recorded_environment(root, report):
    """Return the original environment and any discrepancy with its report summary."""
    if "schema_version" not in report:
        return report.get("environment", {}), None
    expected = report.get("artifacts", {}).get("environment.json")
    try:
        path = safe_child(root, "environment.json")
        if not expected or digest(path) != expected:
            return {}, "environment.json: missing or unmatched environment hash"
        env = read_json(path)
        if not isinstance(env, dict):
            return {}, "environment.json: expected an object"
        return env, None if env == report.get("environment") else "环境摘要与已校验的 environment.json 不一致"
    except (OSError, ValueError) as exc:
        return {}, f"environment.json: {exc}"


def read_evidence(directory, case_id, kind, limit=2 * 1024 * 1024):
    """Read and verify only the requested raw artifact, without replaying cases."""
    root = Path(directory).resolve()
    report = validate_manifest(read_json(safe_child(root, "report.json")))
    legacy = "schema_version" not in report
    metadata = legacy_report(root, report) if legacy else report
    case = next(case for case in metadata["cases"] if case["id"] == case_id)
    if kind not in ("jsonl", "smaps", "syscalls", "file", "file_stderr", "ldd", "ldd_stderr", "readelf", "readelf_stderr", "kernel", "stderr"):
        raise ValueError("invalid evidence type")
    relative = case["artifacts"][kind]
    raw = safe_child(root, relative)
    with raw.open("rb") as stream:
        payload = stream.read(limit + 1)
    if len(payload) > limit:
        raise ValueError("evidence exceeds viewer size limit")
    if not legacy:
        expected = report.get("artifacts", {}).get(relative)
        if not expected:
            raise ValueError("raw evidence missing from artifact manifest")
        if hashlib.sha256(payload).hexdigest() != expected:
            raise ValueError("artifact hash mismatch: " + relative)
    return payload


def replay_student_contract(root, grade, artifacts, artifact_errors):
    if grade.get("status") != "passed" and grade.get("evidence") != CONTRACT_LOG:
        return {**grade, "checks": []}
    if CONTRACT_LOG not in artifacts or CONTRACT_LOG in artifact_errors:
        return {"status": "unverified", "checks": [], "diagnostics": "Student contract output is missing or unverified."}
    try:
        checks = contract_checks(safe_child(root, CONTRACT_LOG).read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError, KeyError) as exc:
        return {"status": "failed", "checks": [], "diagnostics": str(exc), "evidence": CONTRACT_LOG}
    return {"status": "passed" if all(row["status"] == "passed" for row in checks) else "failed",
            "checks": checks, "evidence": CONTRACT_LOG}


def load_run(directory):
    root = Path(directory).resolve()
    original, report_hash = read_hashed_report(root)
    legacy = "schema_version" not in original
    report = legacy_report(root, original) if legacy else copy.deepcopy(original)
    report.update(view_mode="historical_replay", replayed_at=timestamp(), original_report_sha256=report_hash)
    source_errors = []
    for rel, sha in report.get("sources", {}).items():
        try:
            p = safe_child(root, rel if legacy else "source/" + rel)
            if digest(p) != sha:
                source_errors.append("source hash mismatch: " + rel)
        except (OSError, ValueError) as exc:
            source_errors.append(f"source unavailable: {rel}: {exc}")
    if not report.get("sources"):
        source_errors.append("source manifest missing")
    artifact_errors = {}
    for rel, sha in report.get("artifacts", {}).items():
        if rel == "environment.json" and not legacy:
            continue  # recorded_environment verifies the hash and reads the authoritative values.
        try:
            if digest(safe_child(root, rel)) != sha:
                artifact_errors[rel] = "artifact hash mismatch: " + rel
        except (OSError, ValueError) as exc:
            artifact_errors[rel] = f"artifact unavailable: {rel}: {exc}"
    grade = report.get("student_contract")
    if isinstance(grade, dict):
        report["student_contract"] = replay_student_contract(root, grade, report.get("artifacts", {}), artifact_errors)
    if not legacy:
        report["environment"], conflict = recorded_environment(root, original)
        if conflict:
            artifact_errors["environment.json"] = conflict
    raw_paths = {rel for case in report.get("cases", []) for rel in case.get("artifacts", {}).values()}
    shared_errors = source_errors + [error for rel, error in artifact_errors.items() if rel not in raw_paths]
    errors = source_errors + list(artifact_errors.values())
    for case in report.get("cases", []):
        # Always discard derived fields, even when the saved process failed.
        case["data"] = None
        case["validation"] = {"status": "insufficient_evidence", "checks": []}
        case.pop("integrity", None)
        if case.get("status") != "completed":
            continue
        try:
            if shared_errors:
                raise ValueError("shared source/environment manifest verification failed")
            artifacts = case["artifacts"]
            if not legacy and any(relative not in report["artifacts"] for relative in artifacts.values()):
                raise ValueError("raw evidence missing from artifact manifest")
            case_errors = [artifact_errors[rel] for rel in artifacts.values() if rel in artifact_errors]
            if case_errors:
                raise ValueError("; ".join(case_errors))
            stderr = artifacts.get("stderr") or artifacts.get("kernel") or artifacts.get("smaps")
            data = parse_case(safe_child(root, artifacts["jsonl"]), safe_child(root, stderr), case["suite"], case["parameters"])
            validation = validate_measurements(case["suite"], data)
            case.update(data=data, validation=validation, integrity="legacy_partial" if legacy else "verified")
        except (OSError, ValueError, KeyError, TypeError) as exc:
            case.update(integrity="failed", error={"code": "replay_evidence_invalid", "message": str(exc)})
            errors.append(f"{case['id']}: {exc}")
    report["integrity"] = {"status": "failed" if errors else "legacy_partial" if legacy else "verified", "errors": errors,
                           "note": "Legacy raw files have no original hash manifest; current JSONL/smaps consistency checked." if legacy else "Hashes detect file changes relative to this manifest; this is not a signed attestation."}
    report["diagnosis"] = diagnose(report)
    return report
