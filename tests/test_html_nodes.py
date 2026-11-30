"""No model inference: real short video decoding, portable HTML and safe output names."""

import base64
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import types

import numpy as np
from PIL import Image
import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("toolbox_html_test", ROOT / "nodes/html_nodes.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
Convert, Save = module.ToolBoxVideoTo360HTML, module.ToolBoxSaveHTML


@pytest.fixture(autouse=True)
def runtime(monkeypatch, tmp_path):
    monkeypatch.setattr(module, "_interrupt", lambda: None)
    monkeypatch.setitem(sys.modules, "folder_paths", types.SimpleNamespace(get_output_directory=lambda: str(tmp_path)))


@pytest.fixture
def batch():
    return np.stack([np.full((12, 20, 3), x / 9, dtype=np.float32) for x in range(10)])


def embedded(page):
    return json.loads(page.split("const frames = ", 1)[1].split(";\n", 1)[0])


def test_batch_sampling_resize_and_offline_content(batch):
    result = Convert().convert(images=batch, max_frames=3, max_side=10, image_fps=10,
                                    start_seconds=.2, end_seconds=.8,
                                    title='测试 </title><script>alert("x")</script>')
    page, count = result["result"]
    assert result["ui"]["toolbox_html_preview"] == [{"html": page, "frame_count": count}]
    assert count == 3
    images = [Image.open(io.BytesIO(base64.b64decode(x.split(",", 1)[1]))) for x in embedded(page)]
    assert [x.size for x in images] == [(10, 6)] * 3
    assert [np.asarray(x).mean() for x in images] == pytest.approx([57, 113, 198], abs=2)
    assert "&lt;/title&gt;&lt;script&gt;" in page
    assert page.count("<script>") == 1
    assert "__TOOLBOX_" not in page
    assert "https://" not in page and "http://" not in page
    assert "fetch(" not in page


@pytest.mark.parametrize("args", [dict(), dict(video_path="missing", images=np.zeros((2, 1, 1, 3))),
    dict(images=np.zeros((1, 1, 1, 3))), dict(images=np.zeros((2, 1, 1, 3)), start_seconds=1),
    dict(images=np.zeros((2, 1, 1, 3)), end_seconds=.1, start_seconds=.2),
    dict(images=np.zeros((2, 1, 1, 3)), image_fps=float("nan")),
    dict(images=np.zeros((2, 1, 1, 3)), max_frames=1),
    dict(images=np.full((2, 1, 1, 3), np.nan))])
def test_invalid_inputs(args):
    with pytest.raises(ValueError):
        Convert().convert(**args)


def test_file_decoding_matches_batch_and_updates_fingerprint(tmp_path):
    path = tmp_path / "参考 video.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x48:r=10:d=1",
                    "-c:v", "libx264", "-threads", "1", str(path)], check=True)
    original = path.read_bytes()
    page, count = Convert().convert(video_path=str(path), max_frames=4, start_seconds=.2, end_seconds=.8)["result"]
    assert count == 4
    assert all(Image.open(io.BytesIO(base64.b64decode(x.split(",", 1)[1]))).size == (64, 48) for x in embedded(page))
    assert list(tmp_path.iterdir()) == [path] and path.read_bytes() == original
    before = Convert.IS_CHANGED(video_path=str(path))
    path.write_bytes(original + b"x")
    assert before != Convert.IS_CHANGED(video_path=str(path))
    path.write_text("invalid video")
    with pytest.raises(ValueError, match="Cannot open"):
        Convert().convert(video_path=str(path))


def test_saving_utf8_relative_absolute_numbering_and_concurrency(tmp_path):
    page = "<!doctype html><title>中文 360°</title>"
    first = Path(Save().save(page, "html/模型", "参考.html")["result"][0])
    assert first == tmp_path / "html/模型/参考_00001.html"
    assert first.read_text(encoding="utf-8") == page
    with ThreadPoolExecutor(max_workers=5) as pool:
        paths = list(pool.map(lambda _: Save().save(page, str(first.parent), "参考")["result"][0], range(10)))
    assert len(set(paths)) == 10 and str(first) not in paths
    assert first.read_text(encoding="utf-8") == page
    assert Path(Save().save(page, "", "other")["result"][0]).parent == tmp_path
    for prefix in ["", "../bad", "a/b", "a\\b", "..", "x\ny"]:
        with pytest.raises(ValueError):
            Save().save(page, "html", prefix)
    with pytest.raises(ValueError):
        Save().save("", "html", "valid")


def test_interrupt_does_not_return_partial_html(batch, monkeypatch):
    def cancel():
        raise InterruptedError("cancelled")
    monkeypatch.setattr(module, "_interrupt", cancel)
    with pytest.raises(InterruptedError):
        Convert().convert(images=batch)


def test_native_video_preserves_trim_crop_and_in_memory_frames(tmp_path, monkeypatch):
    comfy = Path("/root/ComfyUI")
    if not (comfy / "folder_paths.py").is_file():
        pytest.skip("Native VIDEO requires a ComfyUI environment")
    # Restore the real runtime module for the ComfyUI API imports.
    monkeypatch.delitem(sys.modules, "folder_paths", raising=False)
    sys.path.append(str(comfy))
    import comfy.cli_args
    comfy.cli_args.args.cpu = True
    from comfy_api.input_impl import VideoFromFile, VideoFromComponents
    from comfy_api.latest import Types
    import torch
    from fractions import Fraction
    path = tmp_path / "native.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x48:r=10:d=1",
                    "-c:v", "libx264", "-threads", "1", str(path)], check=True)
    source = VideoFromFile(str(path), start_time=.2, duration=.4)
    def no_materialization(*args):
        pytest.fail("File VIDEO should sample without materializing all frames")
    with monkeypatch.context() as patch:
        patch.setattr(VideoFromFile, "get_components", no_materialization)
        page, count = Convert().convert(video=source)["result"]
        assert count == 4
        with pytest.raises(ValueError):
            Convert().convert(video=source, start_seconds=.5)
    cropped = source.as_cropped(0, 0, 32, 24)
    page, count = Convert().convert(video=cropped)["result"]
    assert count == 4
    assert Image.open(io.BytesIO(base64.b64decode(embedded(page)[0].split(",", 1)[1]))).size == (32, 24)
    video = VideoFromComponents(Types.VideoComponents(images=torch.zeros((4, 12, 20, 3)), frame_rate=Fraction(10)))
    assert Convert().convert(video=video)["result"][1] == 4


def test_preview_html_is_an_output_node_and_does_not_save_files(tmp_path):
    node = module.ToolBoxPreview360HTML()
    page = '<!doctype html><title>360° 预览</title>'
    assert node.OUTPUT_NODE and Convert.OUTPUT_NODE
    assert node.preview(page) == {"ui": {"toolbox_html_preview": [{"html": page}]}, "result": (page,)}
    assert list(tmp_path.iterdir()) == []
    for value in [None, "", "  "]:
        with pytest.raises(ValueError):
            node.preview(value)
