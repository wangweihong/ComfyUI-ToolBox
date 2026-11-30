// Keep generated pages out of workflow serialization and isolate their scripts from ComfyUI.
function previewDocument(html) {
    const page = new DOMParser().parseFromString(html, "text/html");
    const policy = page.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";
    page.head.prepend(policy);
    return "<!doctype html>\n" + page.documentElement.outerHTML;
}

function makeFrame() {
    const frame = document.createElement("iframe");
    frame.title = "360° HTML 交互预览";
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("allow", "fullscreen *");
    frame.allowFullscreen = true;
    frame.referrerPolicy = "no-referrer";
    Object.assign(frame.style, {width:"100%",height:"100%",minHeight:"0",flex:"1",border:"0",background:"#111"});
    return frame;
}

export function attachHTMLPreview(node) {
    const inputCount = node.widgets?.length || 0;
    const root = document.createElement("section");
    root.className = "tb-html-preview";
    Object.assign(root.style, {width:"100%",height:"100%",display:"flex",flexDirection:"column",gap:"6px",boxSizing:"border-box",padding:"6px",background:"#191919",borderRadius:"8px"});
    const toolbar = document.createElement("div");
    Object.assign(toolbar.style, {display:"flex",alignItems:"center",justifyContent:"space-between",gap:"8px",color:"#ddd",font:"12px system-ui,sans-serif"});
    const status = document.createElement("span");
    status.textContent = "运行后预览 / Run to preview";
    const expand = document.createElement("button");
    expand.type = "button"; expand.textContent = "放大预览"; expand.disabled = true;
    Object.assign(expand.style, {padding:"5px 10px",border:"1px solid #555",borderRadius:"6px",background:"#292929",color:"#eee",cursor:"pointer"});
    toolbar.append(status, expand);
    const frame = makeFrame(); frame.hidden = true;
    root.append(toolbar, frame);
    let source = "", rendered = "", dialog = null, largeFrame = null;

    function closeDialog() {
        dialog?.remove(); dialog = null; largeFrame = null;
    }
    expand.onclick = () => {
        if (!rendered || dialog) return;
        dialog = document.createElement("dialog");
        dialog.className = "tb-html-preview-dialog";
        dialog.setAttribute("aria-label", "360° HTML 放大预览");
        Object.assign(dialog.style, {position:"fixed",width:"min(1200px,94vw)",height:"90vh",maxWidth:"94vw",maxHeight:"94vh",padding:"12px",boxSizing:"border-box",border:"1px solid #555",borderRadius:"12px",background:"#191919",color:"#eee"});
        const layout = document.createElement("div");
        Object.assign(layout.style, {height:"100%",display:"flex",flexDirection:"column",gap:"8px"});
        const heading = document.createElement("div");
        Object.assign(heading.style, {display:"flex",alignItems:"center",justifyContent:"space-between"});
        const label = document.createElement("strong"); label.textContent = "360° HTML 预览";
        const close = document.createElement("button"); close.textContent = "关闭"; close.type = "button";
        close.onclick = closeDialog;
        heading.append(label, close);
        largeFrame = makeFrame(); largeFrame.srcdoc = rendered;
        layout.append(heading, largeFrame); dialog.append(layout);
        dialog.addEventListener("cancel", event => {event.preventDefault(); closeDialog();});
        document.body.append(dialog); dialog.showModal(); close.focus();
    };

    const widget = node.addDOMWidget("html_360_preview", "custom", root, {serialize:false});
    widget.serialize = false;
    widget.serializeValue = () => undefined;
    widget.computeSize = width => [width || node.size[0], 440];
    function fit() {
        const size = node.computeSize?.() || node.size;
        node.setSize?.([Math.max(440, node.size[0]), Math.max(node.size[1], size[1])]);
    }
    fit();
    const configured = node.onConfigure;
    node.onConfigure = function () {
        const result = configured?.apply(this, arguments); fit(); return result;
    };
    const executed = node.onExecuted;
    node.onExecuted = function (message) {
        const result = executed?.apply(this, arguments);
        const payload = message?.toolbox_html_preview?.[0];
        if (typeof payload?.html !== "string" || !payload.html.trim()) return result;
        if (source !== payload.html) {
            source = payload.html; rendered = previewDocument(source);
            frame.srcdoc = rendered;
            if (largeFrame) largeFrame.srcdoc = rendered;
        }
        frame.hidden = false; expand.disabled = false;
        status.textContent = payload.frame_count ? `360° · ${payload.frame_count} 帧 · 拖动旋转` : "360° HTML · 拖动旋转";
        this.setDirtyCanvas?.(true, true);
        return result;
    };
    const serialized = node.onSerialize;
    node.onSerialize = function (info) {
        const result = serialized?.apply(this, arguments);
        if (Array.isArray(info.widgets_values)) info.widgets_values = info.widgets_values.slice(0, inputCount);
        return result;
    };
    const removed = node.onRemoved;
    node.onRemoved = function () {
        closeDialog(); frame.remove(); root.remove(); source = rendered = "";
        return removed?.apply(this, arguments);
    };
    return {root, frame};
}
