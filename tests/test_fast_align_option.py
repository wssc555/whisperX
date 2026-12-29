"""Tests for the optional Numba accelerated forced-alignment flag."""

import numpy as np
import torch

import whisperx.alignment as A


def _emission():
    generator = torch.Generator().manual_seed(0)
    return torch.log_softmax(torch.randn(12, 5, generator=generator), dim=-1)


def test_fast_align_false_bypasses_numba_cores(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("Numba core must not run when fast_align=False")

    monkeypatch.setattr(A, "_HAS_NUMBA", True)
    monkeypatch.setattr(A, "_get_trellis_core", fail, raising=False)
    monkeypatch.setattr(A, "_backtrack_core", fail, raising=False)

    emission = _emission()
    tokens = [1, 2, 3]
    trellis = A.get_trellis(emission, tokens, 0, fast_align=False)
    path = A.backtrack(trellis, emission, tokens, 0, fast_align=False)

    assert trellis.shape == (emission.size(0) + 1, len(tokens) + 1)
    assert path is not None


def test_fast_align_true_uses_numba_cores_when_available(monkeypatch):
    calls = []

    def fake_trellis(emission_np, tokens_np, blank_id):
        calls.append("get_trellis")
        return np.zeros((emission_np.shape[0] + 1, tokens_np.shape[0] + 1), dtype=np.float32)

    def fake_backtrack(trellis_np, emission_np, tokens_np, blank_id):
        calls.append("backtrack")
        return (
            np.array([0], dtype=np.int64),
            np.array([0], dtype=np.int64),
            np.array([1.0], dtype=np.float32),
            True,
        )

    monkeypatch.setattr(A, "_HAS_NUMBA", True)
    monkeypatch.setattr(A, "_get_trellis_core", fake_trellis, raising=False)
    monkeypatch.setattr(A, "_backtrack_core", fake_backtrack, raising=False)

    emission = _emission()
    tokens = [1, 2]
    trellis = A.get_trellis(emission, tokens, 0, fast_align=True)
    path = A.backtrack(trellis, emission, tokens, 0, fast_align=True)

    assert calls == ["get_trellis", "backtrack"]
    assert len(path) == 1
