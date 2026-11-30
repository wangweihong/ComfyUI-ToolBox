"""Portable, embedded-frame orbit viewers and a general HTML output node."""

import base64
import html
import io
import json
import math
import os
from pathlib import Path
import re


def _interrupt():
    import comfy.model_management
    comfy.model_management.throw_exception_if_processing_interrupted()


def _path(value):
    source = Path(value.strip()).expanduser().resolve()
    if not value.strip() or not source.is_file():
        raise ValueError(f"Video file does not exist / 视频文件不存在: {value}")
    return source


def _indices(count, fps, start, end, limit):
    # An end time is exclusive; 0 means the end of the source.
    first = math.ceil(start * fps - 1e-6)
    stop = min(count, math.ceil(end * fps - 1e-6)) if end else count
    if first >= stop:
        raise ValueError("Selected interval has no frames / 所选时间范围没有视频帧")
    size = min(stop - first, limit)
    if size < 2:
        raise ValueError("At least two frames are required / 旋转查看至少需要两帧")
    return [first + i * (stop - first - 1) // (size - 1) for i in range(size)]


def _encode(image, max_side, quality):
    from PIL import Image
    image = image.convert("RGB")
    if max_side:
        image.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def _batch_frames(images, fps, start, end, limit, max_side, quality):
    import numpy as np
    from PIL import Image
    if len(images.shape) != 4 or images.shape[-1] not in (1, 3, 4):
        raise ValueError("images must be an IMAGE batch [N,H,W,C]")
    frames = []
    for index in _indices(len(images), fps, start, end, limit):
        _interrupt()
        frame = images[index]
        if hasattr(frame, "detach"):
            frame = frame.detach().cpu().float().numpy()
        pixels = np.asarray(frame)
        if not np.isfinite(pixels).all():
            raise ValueError("IMAGE contains non-finite pixels")
        pixels = np.rint(np.clip(pixels, 0, 1) * 255).astype(np.uint8)
        if pixels.shape[-1] == 1:
            pixels = pixels[..., 0]
        frames.append(_encode(Image.fromarray(pixels), max_side, quality))
    return frames


def _file_frames(source, start, end, limit, max_side, quality, video=None):
    import cv2
    from PIL import Image
    cap = cv2.VideoCapture(str(source))
    try:
        if not cap.isOpened():
            raise ValueError(f"Cannot open video / 无法打开视频: {source}")
        count, fps = cap.get(cv2.CAP_PROP_FRAME_COUNT), cap.get(cv2.CAP_PROP_FPS)
        if not math.isfinite(count) or not math.isfinite(fps) or count < 2 or fps <= 0:
            raise ValueError("Video has no valid frame count/rate; use decoded IMAGE frames instead")
        offset, duration = (video.get_active_trim_window() if video is not None and
                            hasattr(video, "get_active_trim_window") else (0, 0))
        if video is not None:
            size = (int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
            # A virtual crop must be applied by the native VIDEO implementation.
            if tuple(video.get_dimensions()) != size:
                return None
        if duration > 0:
            if start >= duration:
                raise ValueError("Start is outside the trimmed VIDEO / 起始时间超出裁剪后的视频")
            end = min(end, duration) if end else duration
        indices = _indices(int(count), fps, offset + start, offset + end if end else 0, limit)
        frames, wanted = [], iter(indices)
        target = next(wanted)
        # Sequential decoding avoids inaccurate keyframe seeking and retains only sampled JPEGs.
        for index in range(indices[-1] + 1):
            _interrupt()
            if index != target:
                if not cap.grab():
                    raise ValueError("Video ended before the selected frames / 视频提前结束")
                continue
            ok, frame = cap.read()
            if not ok:
                raise ValueError(f"Cannot decode video frame {index} / 视频帧解码失败")
            frames.append(_encode(Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)), max_side, quality))
            target = next(wanted, -1)
        return frames
    finally:
        cap.release()


class ToolBoxVideoTo360HTML:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "max_frames": ("INT", {"default": 120, "min": 2, "max": 720,
                    "tooltip": "均匀抽帧上限；越多旋转越流畅，HTML 越大。"}),
                "max_side": ("INT", {"default": 1024, "min": 0, "max": 4096,
                    "tooltip": "内嵌图片最长边，保持比例且不放大；0 保留原尺寸。"}),
                "jpeg_quality": ("INT", {"default": 85, "min": 1, "max": 100}),
                "start_seconds": ("FLOAT", {"default": 0, "min": 0, "step": 0.01,
                    "tooltip": "起始秒数，相对于输入视频或 IMAGE 批次。"}),
                "end_seconds": ("FLOAT", {"default": 0, "min": 0, "step": 0.01,
                    "tooltip": "结束秒数（不含该帧），0 到末尾。可用于选取完整一圈。"}),
                "image_fps": ("FLOAT", {"default": 24, "min": 0.01, "max": 240,
                    "tooltip": "仅 IMAGE 输入的时间换算帧率；VIDEO/路径使用源帧率。"}),
                "title": ("STRING", {"default": "360° 可旋转查看"}),
            },
            "optional": {
                "video": ("VIDEO",),
                "video_path": ("STRING", {"default": "", "tooltip": "服务器视频路径，可连接素材库 path。"}),
                "images": ("IMAGE",),
            },
        }

    RETURN_TYPES = ("STRING", "INT")
    RETURN_NAMES = ("html", "frame_count")
    FUNCTION = "convert"
    CATEGORY = "ToolBox/HTML"
    OUTPUT_NODE = True
    DESCRIPTION = "将一圈环绕视频转成离线 HTML：拖动旋转、缩放、自动旋转。只使用视频已有视角，不重建 3D。VIDEO、路径、IMAGE 三选一。"

    @classmethod
    def IS_CHANGED(cls, video_path="", **kwargs):
        if video_path.strip():
            try:
                stat = _path(video_path).stat()
                return (stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
            except (ValueError, OSError):
                return float("nan")
        return ""

    def convert(self, max_frames=120, max_side=1024, jpeg_quality=85, start_seconds=0,
                end_seconds=0, image_fps=24, title="360° 可旋转查看", video=None,
                video_path="", images=None):
        if sum((video is not None, bool(video_path.strip()), images is not None)) != 1:
            raise ValueError("Connect exactly one of VIDEO, video_path or IMAGE / VIDEO、路径、IMAGE 请三选一")
        if not (2 <= max_frames <= 720 and 0 <= max_side <= 4096 and 1 <= jpeg_quality <= 100):
            raise ValueError("Invalid frame count, size or JPEG quality")
        if (not all(math.isfinite(x) for x in (start_seconds, end_seconds, image_fps)) or
                start_seconds < 0 or end_seconds < 0 or image_fps <= 0 or
                end_seconds and end_seconds <= start_seconds):
            raise ValueError("Invalid time range or IMAGE frame rate / 时间范围或帧率无效")
        args = (start_seconds, end_seconds, max_frames, max_side, jpeg_quality)
        if video_path.strip():
            frames = _file_frames(_path(video_path), *args)
        elif video is not None:
            # Only the native file handle promises that the source represents its pixels.
            # Other VIDEO implementations may compose, crop or lazily generate frames.
            from comfy_api.input_impl import VideoFromFile
            frames = None
            if isinstance(video, VideoFromFile):
                source = video.get_stream_source()
                if isinstance(source, (str, os.PathLike)):
                    frames = _file_frames(_path(str(source)), *args, video=video)
            if frames is None:
                components = video.get_components()
                frames = _batch_frames(components.images, float(components.frame_rate), *args)
        else:
            frames = _batch_frames(images, image_fps, *args)
        template = Path(__file__).with_name("orbit_viewer.html").read_text(encoding="utf-8")
        # JSON is embedded in a script element; prevent markup from ending that element.
        data = json.dumps(frames).replace("<", "\\u003c")
        page = template.replace("__TOOLBOX_FRAMES__", data).replace("__TOOLBOX_TITLE__", html.escape(title))
        return {"ui": {"toolbox_html_preview": [{"html": page, "frame_count": len(frames)}]},
                "result": (page, len(frames))}


class ToolBoxPreview360HTML:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"html": ("STRING", {"forceInput": True})}}

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("html",)
    FUNCTION = "preview"
    CATEGORY = "ToolBox/HTML"
    OUTPUT_NODE = True
    DESCRIPTION = "直接预览内嵌的 360° HTML，支持拖动旋转和放大查看。不保存文件，HTML 原样传出，可继续连接 Save HTML。"

    def preview(self, html):
        if not isinstance(html, str) or not html.strip():
            raise ValueError("HTML cannot be empty / HTML 内容不能为空")
        return {"ui": {"toolbox_html_preview": [{"html": html}]}, "result": (html,)}


class ToolBoxSaveHTML:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "html": ("STRING", {"forceInput": True}),
            "directory": ("STRING", {"default": "html",
                "tooltip": "保存目录：相对路径位于 ComfyUI output 下，也可填写服务器绝对路径。空白使用 output。"}),
            "prefix": ("STRING", {"default": "360-viewer",
                "tooltip": "文件名前缀，自动添加 _00001.html 等序号，不覆盖已有文件。"}),
        }}

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("file_path",)
    FUNCTION = "save"
    CATEGORY = "ToolBox/HTML"
    OUTPUT_NODE = True
    DESCRIPTION = "保存 HTML 字符串为 UTF-8 文件；只需目录和前缀，自动编号，输出服务器绝对路径。"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # Saving is an explicit side effect: repeated queues produce new files.
        return float("nan")

    def save(self, html, directory="html", prefix="360-viewer"):
        import folder_paths
        if not isinstance(html, str) or not html.strip():
            raise ValueError("HTML cannot be empty / HTML 内容不能为空")
        prefix = prefix.strip()
        if prefix.lower().endswith(".html"):
            prefix = prefix[:-5]
        if not prefix or prefix in (".", "..") or re.search(r'[<>:"/\\|?*\x00-\x1f]', prefix):
            raise ValueError("prefix must be a filename, without directories / 前缀不能包含目录或非法文件名字符")
        root = Path(directory.strip()).expanduser() if directory.strip() else Path(folder_paths.get_output_directory())
        if not root.is_absolute():
            root = Path(folder_paths.get_output_directory()) / root
        root = root.resolve()
        root.mkdir(parents=True, exist_ok=True)
        pattern = re.compile(re.escape(prefix) + r"_(\d+)\.html$")
        counter = max((int(match[1]) for file in root.iterdir()
                       if (match := pattern.fullmatch(file.name))), default=0) + 1
        while True:
            destination = root / f"{prefix}_{counter:05d}.html"
            try:
                handle = destination.open("x", encoding="utf-8")
                break
            except FileExistsError:
                counter += 1
        try:
            with handle:
                handle.write(html)
        except BaseException:
            destination.unlink(missing_ok=True)
            raise
        return {"ui": {"text": [str(destination)]}, "result": (str(destination),)}


NODE_CLASS_MAPPINGS = {
    "ToolBoxVideoTo360HTML": ToolBoxVideoTo360HTML,
    "ToolBoxPreview360HTML": ToolBoxPreview360HTML,
    "ToolBoxSaveHTML": ToolBoxSaveHTML,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ToolBoxVideoTo360HTML": "tb-video-to-360-html",
    "ToolBoxPreview360HTML": "tb-preview-360-html",
    "ToolBoxSaveHTML": "tb-save-html",
}
