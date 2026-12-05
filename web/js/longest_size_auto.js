import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";

const CUSTOM_SCALE = "自定义倍数";
const HIDDEN_TYPE = "toolboxHidden";
const PREVIEW_HEIGHT = 150;
const WIDGET_HEIGHT = 222;
const PREVIEW_PADDING = 8;
const PREVIEW_LABEL_SPACE = 24;

function rememberWidget(widget) {
    if (!widget._tbOriginal) {
        widget._tbOriginal = { hidden: widget.hidden, type: widget.type, computeSize: widget.computeSize };
    }
}

function setWidgetVisible(widget, visible) {
    if (!widget) return;
    rememberWidget(widget);
    if (visible) {
        widget.type = widget._tbOriginal.type;
        widget.computeSize = widget._tbOriginal.computeSize;
        widget.hidden = widget._tbOriginal.hidden ?? false;
    } else {
        widget.hidden = true;
        widget.type = HIDDEN_TYPE;
        widget.computeSize = () => [0, -4];
    }
}

function focusFactor(scale, custom) {
    if (scale === CUSTOM_SCALE) {
        const value = Number(custom);
        return Number.isFinite(value) && value > 0 ? value : null;
    }
    const value = Number(String(scale).replace("×", ""));
    return Number.isFinite(value) && value > 0 ? value : null;
}

function scaledSize(width, height, factor, step) {
    const align = Math.max(1, Number(step) || 1);
    const w = Math.max(align, Math.round((width * factor) / align) * align);
    const h = Math.max(align, Math.round((height * factor) / align) * align);
    return { width: w, height: h, longEdge: Math.max(w, h) };
}

function pixelSummary(width, height, longEdge) {
    const pixels = width * height;
    if (!Number.isFinite(pixels) || width <= 0 || height <= 0) return "请选择有效比例";
    return `${width}×${height} px · ${(pixels / 10000).toFixed(1)} 万像素（${(pixels / 1000000).toFixed(2)} MP）`;
}

function addPreview(node) {
    node.toolboxInputWidgetCount = node.widgets.length;
    const summary = document.createElement("div");
    summary.textContent = "连接图像后显示缩放后的框体、宽高与总像素";
    summary.setAttribute("aria-label", "缩放后的尺寸与像素数");
    Object.assign(summary.style, {
        flex: "0 0 46px", boxSizing: "border-box", fontSize: "12px", lineHeight: "18px",
        padding: "3px 6px", textAlign: "center", color: "var(--input-text)",
        whiteSpace: "pre-line", overflow: "hidden",
    });

    const root = document.createElement("div");
    Object.assign(root.style, {
        width: "100%", height: "100%", minWidth: "0", display: "flex",
        flexDirection: "column", color: "var(--input-text)",
        background: "var(--comfy-input-bg)", overflow: "hidden",
    });
    const stage = document.createElement("div");
    Object.assign(stage.style, {
        height: `${PREVIEW_HEIGHT}px`, flex: `0 0 ${PREVIEW_HEIGHT}px`,
        padding: `${PREVIEW_LABEL_SPACE}px ${PREVIEW_LABEL_SPACE + PREVIEW_PADDING}px ${PREVIEW_PADDING}px ${PREVIEW_PADDING}px`,
        boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center",
    });
    const frame = document.createElement("div");
    frame.hidden = true;
    Object.assign(frame.style, {
        position: "relative", boxSizing: "border-box", flexShrink: "0",
        border: "1px solid currentColor", background: "rgba(128, 128, 128, 0.15)",
    });
    const widthLabel = document.createElement("span");
    const heightLabel = document.createElement("span");
    for (const label of [widthLabel, heightLabel]) {
        Object.assign(label.style, {
            position: "absolute", fontSize: "11px", lineHeight: "16px", whiteSpace: "nowrap",
        });
    }
    Object.assign(widthLabel.style, { bottom: "calc(100% + 4px)", left: "50%", transform: "translateX(-50%)" });
    Object.assign(heightLabel.style, {
        top: "50%", left: "calc(100% + 14px)", transform: "translate(-50%, -50%) rotate(90deg)",
    });
    frame.append(widthLabel, heightLabel);
    stage.append(frame);

    const caption = document.createElement("div");
    Object.assign(caption.style, {
        flex: "0 0 20px", fontSize: "12px", lineHeight: "20px", textAlign: "center",
        padding: "0 6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
    });
    root.append(stage, caption, summary);

    node.toolboxPreview = { frame, caption, widthLabel, heightLabel, summary };
    const widget = node.addDOMWidget("size_preview", "customtext", root, {
        serialize: false,
        getMinHeight: () => WIDGET_HEIGHT,
        getMaxHeight: () => WIDGET_HEIGHT,
    });
    widget.serialize = false;
    widget.serializeValue = () => undefined;
    widget.computeSize = () => [node.size[0], WIDGET_HEIGHT];
}

function renderPreview(node, width, height, factor, step, note, isActual = false) {
    const preview = node.toolboxPreview;
    if (!preview) return;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || factor == null) {
        preview.frame.hidden = true;
        preview.caption.textContent = "请选择有效比例";
        preview.summary.textContent = "连接图像后显示缩放后的框体、宽高与总像素";
        return;
    }
    const size = scaledSize(width, height, factor, step);
    preview.frame.hidden = false;
    preview.widthLabel.textContent = `${size.width} px`;
    preview.heightLabel.textContent = `${size.height} px`;
    preview.frame.style.aspectRatio = `${width} / ${height}`;
    preview.frame.style.width = `min(100%, ${((PREVIEW_HEIGHT - PREVIEW_PADDING - PREVIEW_LABEL_SPACE) * width) / height}px)`;
    preview.caption.textContent = isActual
        ? `${width}×${height} · 实际输出（长边 ${size.longEdge}）`
        : `${width}×${height} × ${factor} → ${size.width}×${size.height}（长边 ${size.longEdge}）`;
    preview.caption.title = preview.caption.textContent;
    preview.summary.textContent = pixelSummary(size.width, size.height, size.longEdge);
    preview.summary.title = note ? `${preview.summary.textContent}\n${note}` : preview.summary.textContent;
}

function upstreamOrigin(node) {
    const slot = node.inputs?.find((input) => input.name === "image");
    if (!slot || slot.link == null) return null;
    const graph = node.graph ?? app.graph;
    const link = graph.links?.[slot.link] ?? graph.links?.get?.(slot.link);
    const originId = Array.isArray(link) ? link[1] : link?.origin_id;
    if (originId == null) return null;
    return graph.getNodeById?.(originId) ?? graph._nodes_by_id?.[originId] ?? null;
}

function upstreamImageWidget(node) {
    const origin = upstreamOrigin(node);
    const widget = origin?.widgets?.find((w) => w.name === "image" || w.name === "image_path");
    if (!widget || typeof widget.value !== "string" || !widget.value) return null;
    return widget;
}

function watchUpstream(node, onChange) {
    const widget = upstreamImageWidget(node);
    if (!widget || widget._tbWatch) return;
    widget._tbWatch = true;
    const callback = widget.callback;
    widget.callback = function () {
        const out = callback?.apply(this, arguments);
        onChange();
        return out;
    };
}

function probeImageSize(node, apply) {
    const widget = upstreamImageWidget(node);
    if (!widget) return;
    const source = { name: widget.value, type: "input" };
    const [subfolder, file] = source.name.includes("/")
        ? [source.name.slice(0, source.name.lastIndexOf("/")), source.name.slice(source.name.lastIndexOf("/") + 1)]
        : ["", source.name];
    const url = `/view?filename=${encodeURIComponent(file)}&type=${source.type}&subfolder=${encodeURIComponent(subfolder)}`;
    const img = new Image();
    img.onload = () => {
        if (img.naturalWidth && img.naturalHeight) apply(img.naturalWidth, img.naturalHeight);
    };
    img.src = url + `&t=${Date.now()}`;
}

const liveNodes = new Set();

api.addEventListener("execution_start", () => {
    for (const node of liveNodes) {
        try {
            node.toolboxResetPreview?.();
        } catch (error) {
            // a disposed node should not break the others
        }
    }
});

app.registerExtension({
    name: "eazy.toolbox.longest_size_auto",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "ToolBoxLongestSizeAuto") return;
        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = created?.apply(this, arguments);
            const scaleWidget = this.widgets.find((w) => w.name === "scale");
            const customWidget = this.widgets.find((w) => w.name === "custom_scale");
            const alignWidget = this.widgets.find((w) => w.name === "alignment");
            const widthWidget = this.widgets.find((w) => w.name === "source_width");
            const heightWidget = this.widgets.find((w) => w.name === "source_height");
            addPreview(this);

            const state = { probed: null, actual: null };
            const refresh = () => {
                setWidgetVisible(customWidget, scaleWidget.value === CUSTOM_SCALE);
                const factor = focusFactor(scaleWidget.value, customWidget.value);
                const source = state.actual ?? state.probed ?? {
                    width: Number(widthWidget?.value) || 1024,
                    height: Number(heightWidget?.value) || 1024,
                };
                const note = state.actual
                    ? "以上为实际执行结果。"
                    : state.probed
                        ? "预览来自上游图像；运行后以实际结果为准。"
                        : "未连接图像，预览按手动宽高估算。";
                renderPreview(this, source.width, source.height, state.actual ? 1 : factor,
                              alignWidget?.value ?? "8", note, Boolean(state.actual));
                this.setSize([this.size[0], this.computeSize()[1]]);
                this.setDirtyCanvas(true, true);
            };

            const tryProbe = () => {
                state.probed = null;
                state.actual = null;
                watchUpstream(this, tryProbe);
                probeImageSize(this, (w, h) => {
                    state.probed = { width: w, height: h };
                    refresh();
                });
                refresh();
            };

            for (const widget of [scaleWidget, customWidget, alignWidget, widthWidget, heightWidget]) {
                if (!widget) continue;
                const callback = widget.callback;
                widget.callback = function () {
                    callback?.apply(this, arguments);
                    state.actual = null;
                    refresh();
                };
            }
            const onConnectionsChange = this.onConnectionsChange;
            this.onConnectionsChange = function () {
                const out = onConnectionsChange?.apply(this, arguments);
                tryProbe();
                return out;
            };
            this.toolboxRefreshPreview = tryProbe;
            this.toolboxResetPreview = () => {
                state.actual = null;
                tryProbe();
            };
            this.toolboxApplySize = (width, height) => {
                state.actual = { width, height };
                refresh();
            };
            const removed = this.onRemoved;
            this.onRemoved = function () {
                liveNodes.delete(this);
                return removed?.apply(this, arguments);
            };
            liveNodes.add(this);
            setTimeout(() => {
                watchUpstream(this, tryProbe);
                tryProbe();
                this.setSize([Math.max(this.size[0], 392), Math.max(this.computeSize()[1], 400)]);
                this.setDirtyCanvas(true, true);
            }, 60);
            return result;
        };

        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = configured?.apply(this, arguments);
            setTimeout(() => this.toolboxRefreshPreview?.(), 30);
            return result;
        };

        const executed = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            const result = executed?.apply(this, arguments);
            const size = message?.size;
            if (Array.isArray(size) && size.length >= 2 && this.toolboxApplySize) {
                this.toolboxApplySize(Number(size[0]), Number(size[1]));
            }
            return result;
        };
    },
});
