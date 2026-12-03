import pytest


@pytest.fixture
def classic_video_mode(monkeypatch):
    """Keep tests of the selectable progressive path independent of the product default."""
    monkeypatch.setenv("AGENT_MODE", "classic")
