from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path
from typing import Callable, Iterable, Protocol

from worksphere_processor.models import AiIngestionDocument, IngestionCheckpoint


class BatchEmbedder(Protocol):
    version: str
    dimensions: int

    def embed_batch(self, texts: list[str]) -> list[list[float]]: ...


def normalize_text(raw: str) -> str:
    collapsed = re.sub(r"\r\n", "\n", raw)
    collapsed = re.sub(r"[ \t]+", " ", collapsed)
    collapsed = re.sub(r"[ \t]*\n[ \t]*", "\n", collapsed)
    return collapsed.strip()


def compute_content_hash(doc: AiIngestionDocument) -> str:
    canonical = json.dumps(
        {
            "title": normalize_text(doc.title),
            "content": normalize_text(doc.content),
            "allowed_roles": sorted(set(doc.allowed_roles)),
            "embedding_version": doc.embedding_version,
        },
        sort_keys=True,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def chunk_text(text: str, *, max_words: int = 160, overlap_words: int = 24) -> list[str]:
    words = normalize_text(text).split()
    if not words:
        return []
    if len(words) <= max_words:
        return [" ".join(words)]
    step = max(1, max_words - overlap_words)
    chunks: list[str] = []
    idx = 0
    while idx < len(words):
        chunks.append(" ".join(words[idx : idx + max_words]))
        if idx + max_words >= len(words):
            break
        idx += step
    return chunks


class DeterministicMockEmbedder:
    """Offline deterministic 384-dim unit-norm embedder matching Node's feature-hash layout."""

    def __init__(self, *, dimensions: int = 384, version: str = "mock-v1-384") -> None:
        self.dimensions = dimensions
        self.version = version

    def embed_batch(self, texts: list[str]) -> list[list[float]]:
        return [self._embed_one(text) for text in texts]

    def _embed_one(self, text: str) -> list[float]:
        vec = [0.0] * self.dimensions
        tokens = re.findall(r"[a-z0-9]+", text.lower())
        if not tokens:
            vec[0] = 1.0
            return vec
        for token in tokens:
            self._accumulate(vec, f"tok:{token}", 2.0)
            if len(token) >= 3:
                for i in range(len(token) - 2):
                    self._accumulate(vec, f"tri:{token[i : i + 3]}", 0.5)
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        return [round(v / norm, 6) for v in vec]

    def _accumulate(self, vec: list[float], feature: str, weight: float) -> None:
        digest = hashlib.sha256(feature.encode("utf-8")).digest()
        for probe in range(4):
            offset = probe * 4
            raw_idx = int.from_bytes(digest[offset : offset + 4], "big")
            idx = raw_idx % self.dimensions
            sign = 1.0 if digest[16 + probe] % 2 == 0 else -1.0
            vec[idx] += sign * weight


class ResumableAiIngestionPipeline:
    """Reproducible, checkpointed batch ingestion pipeline with content-hash deduplication."""

    def __init__(
        self,
        embedder: BatchEmbedder,
        checkpoint_path: Path,
        *,
        batch_size: int = 10,
    ) -> None:
        self.embedder = embedder
        self.checkpoint_path = checkpoint_path
        self.batch_size = batch_size
        self._known_hashes: dict[str, str] = {}

    def load_checkpoint(self) -> IngestionCheckpoint:
        if self.checkpoint_path.exists():
            return IngestionCheckpoint.model_validate_json(
                self.checkpoint_path.read_text(encoding="utf-8")
            )
        return IngestionCheckpoint()

    def save_checkpoint(self, checkpoint: IngestionCheckpoint) -> None:
        self.checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
        self.checkpoint_path.write_text(checkpoint.model_dump_json(indent=2), encoding="utf-8")

    def run(
        self,
        documents: Iterable[AiIngestionDocument],
        sink: Callable[[AiIngestionDocument, list[tuple[int, str, list[float]]]], None],
    ) -> IngestionCheckpoint:
        checkpoint = self.load_checkpoint()
        done_set = set(checkpoint.processed_ids)

        pending_docs: list[AiIngestionDocument] = []
        for doc in documents:
            doc_key = f"{doc.org_id}:{doc.source_type}:{doc.source_id}"
            if doc_key in done_set:
                continue
            doc_hash = compute_content_hash(doc)
            if self._known_hashes.get(doc_key) == doc_hash:
                checkpoint.skipped_unchanged += 1
                checkpoint.processed_ids.append(doc_key)
                done_set.add(doc_key)
                continue
            pending_docs.append(doc)

        for start in range(0, len(pending_docs), self.batch_size):
            batch = pending_docs[start : start + self.batch_size]
            for doc in batch:
                doc_key = f"{doc.org_id}:{doc.source_type}:{doc.source_id}"
                chunks = chunk_text(f"{doc.title}\n\n{doc.content}")
                try:
                    embeddings = self.embedder.embed_batch(chunks)
                    records = [
                        (idx, text, vec)
                        for idx, (text, vec) in enumerate(zip(chunks, embeddings, strict=True))
                    ]
                    sink(doc, records)
                    self._known_hashes[doc_key] = compute_content_hash(doc)
                    checkpoint.processed_ids.append(doc_key)
                    checkpoint.indexed_chunks += len(records)
                    if doc_key in checkpoint.failed_ids:
                        checkpoint.failed_ids.remove(doc_key)
                except Exception:
                    if doc_key not in checkpoint.failed_ids:
                        checkpoint.failed_ids.append(doc_key)
                finally:
                    self.save_checkpoint(checkpoint)

        return checkpoint
