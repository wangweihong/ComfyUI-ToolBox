import { app } from "../../../scripts/app.js";
import { attachHTMLPreview } from "./html_preview.mjs";

app.registerExtension({
    name: "eazy.toolbox.html-output",
    beforeRegisterNodeDef(nodeType, nodeData) {
        if (["ToolBoxVideoTo360HTML", "ToolBoxPreview360HTML"].includes(nodeData.name)) {
            const created = nodeType.prototype.onNodeCreated;
            nodeType.prototype.onNodeCreated = function () {
                const result = created?.apply(this, arguments);
                attachHTMLPreview(this);
                return result;
            };
            return;
        }
        if (nodeData.name !== "ToolBoxSaveHTML") return;
        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = created?.apply(this, arguments);
            const inputCount = this.widgets?.length || 0;
            const path = document.createElement("textarea");
            path.readOnly = true;
            path.placeholder = "运行后显示 HTML 保存路径 / Saved HTML path";
            path.setAttribute("aria-label", "HTML 保存路径 / Saved HTML path");
            Object.assign(path.style, {width:"100%",height:"100%",resize:"none",boxSizing:"border-box",
                background:"var(--comfy-input-bg)",color:"var(--input-text)",border:"none",padding:"6px",fontSize:"12px"});
            const widget = this.addDOMWidget("saved_html_path", "customtext", path, {serialize:false});
            widget.serialize = false;
            widget.serializeValue = () => undefined;
            widget.computeSize = () => [this.size[0], 56];
            const executed = this.onExecuted;
            this.onExecuted = function (message) {
                const previous = executed?.apply(this, arguments);
                if (message?.text) path.value = message.text.join("\n");
                return previous;
            };
            const serialized = this.onSerialize;
            this.onSerialize = function (info) {
                const previous = serialized?.apply(this, arguments);
                if (Array.isArray(info.widgets_values)) info.widgets_values = info.widgets_values.slice(0, inputCount);
                return previous;
            };
            return result;
        };
    },
});
