from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from worksphere_processor import (
    AiIngestionDocument,
    DeterministicMockEmbedder,
    ResumableAiIngestionPipeline,
    benchmark_streaming_memory,
    compute_streaming_metrics,
    stream_jsonl_events,
    write_csv_report,
    write_json_report,
)


def test_streaming_jsonl_and_reports(tmp_path: Path) -> None:
    jsonl_file = tmp_path / "events.jsonl"
    jsonl_file.write_text(
        "\n".join(
            [
                '{"org_id":"org1","task_id":"t1","assignee_id":"u1","status":"done","priority":"high","cycle_time_hours":10.0,"due_at":"2026-12-20T00:00:00Z","occurred_at":"2026-12-18T00:00:00Z"}',
                '{"org_id":"org1","task_id":"t2","assignee_id":"u1","status":"blocked","priority":"urgent","due_at":"2026-12-10T00:00:00Z","occurred_at":"2026-12-18T00:00:00Z"}',
                "corrupted-json-line",
                '{"org_id":"org2","task_id":"t3","assignee_id":"u2","status":"done","priority":"low","cycle_time_hours":4.0,"occurred_at":"2026-12-18T00:00:00Z"}',
            ]
        ),
        encoding="utf-8",
    )

    ref_now = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)
    summaries = compute_streaming_metrics(stream_jsonl_events(jsonl_file), reference_now=ref_now)

    assert summaries["org1"].total_events == 2
    assert summaries["org1"].completed_count == 1
    assert summaries["org1"].blocked_count == 1
    assert summaries["org1"].overdue_count == 1
    assert summaries["org1"].avg_cycle_time_hours == 10.0
    assert summaries["org2"].completion_rate == 1.0

    json_out = tmp_path / "report.json"
    csv_out = tmp_path / "report.csv"
    write_json_report(summaries, json_out)
    write_csv_report(summaries, csv_out)
    assert "org1" in json_out.read_text(encoding="utf-8")
    assert "completion_rate" in csv_out.read_text(encoding="utf-8")


def test_streaming_memory_benchmark() -> None:
    metrics = benchmark_streaming_memory(num_records=25_000)
    assert metrics["records_processed"] == 25_000.0
    assert metrics["orgs_aggregated"] == 4.0
    # Streaming aggregation stays well under 15 MB peak RAM for 25,000 events
    assert metrics["peak_memory_mb"] < 15.0


def test_resumable_ai_ingestion_pipeline(tmp_path: Path) -> None:
    checkpoint_file = tmp_path / "checkpoint.json"
    pipeline = ResumableAiIngestionPipeline(
        DeterministicMockEmbedder(),
        checkpoint_file,
        batch_size=2,
    )

    docs = [
        AiIngestionDocument(
            org_id="org1",
            source_type="task",
            source_id="t1",
            title="Task One",
            content="Implement deterministic streaming pipeline.",
            allowed_roles=["org_owner", "team_member"],
        ),
        AiIngestionDocument(
            org_id="org1",
            source_type="task",
            source_id="t2",
            title="Task Two",
            content="Handle partial failure cleanly.",
            allowed_roles=["org_owner"],
        ),
    ]

    stored: list[str] = []

    def flaky_sink(doc: AiIngestionDocument, chunks: list[tuple[int, str, list[float]]]) -> None:
        if doc.source_id == "t2" and len(stored) == 1:
            raise RuntimeError("Simulated vector store transient outage")
        stored.append(doc.source_id)

    cp1 = pipeline.run(docs, flaky_sink)
    assert "org1:task:t1" in cp1.processed_ids
    assert "org1:task:t2" in cp1.failed_ids

    # Resume with healthy sink -> skips t1 and finishes t2 cleanly
    cp2 = pipeline.run(docs, lambda doc, _c: stored.append(doc.source_id))
    assert cp2.failed_ids == []
    assert stored == ["t1", "t2"]
