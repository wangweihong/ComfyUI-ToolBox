import {test, before, after} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {once} from "node:events";
import {chromium} from "playwright";

let server, browser, base, viewer;
before(async () => {
    const module = await readFile(new URL("../web/js/html_preview.mjs", import.meta.url));
    const template = await readFile(new URL("../nodes/orbit_viewer.html", import.meta.url), "utf8");
    const frames = ["red", "green", "blue"].map(color => "data:image/svg+xml;base64," + Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="${color}"/></svg>`).toString("base64"));
    viewer = template.replace("__TOOLBOX_FRAMES__", JSON.stringify(frames)).replaceAll("__TOOLBOX_TITLE__", "预览测试");
    server = createServer((request, response) => {
        if (request.url === "/html_preview.mjs") {
            response.setHeader("Content-Type", "text/javascript"); response.end(module);
        } else {
            response.setHeader("Content-Type", "text/html");
            response.end('<!doctype html><html><head><meta charset="utf-8"></head><body><main style="width:460px;height:500px"></main></body></html>');
        }
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({headless:true});
});
after(async () => {await browser?.close(); await new Promise(resolve => server?.close(resolve));});

async function fixture(t) {
    const page = await browser.newPage({viewport:{width:1000,height:850}});
    t.after(() => page.close());
    const errors = []; page.on("pageerror", error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await page.goto(base);
    await page.evaluate(async () => {
        const {attachHTMLPreview} = await import("/html_preview.mjs");
        window.hooks = [];
        window.node = {widgets:[{name:"title",value:"test"}],size:[410,390],
            addDOMWidget(name,type,element,options) {
                document.querySelector("main").append(element);
                const widget={name,type,element,options}; this.widgets.push(widget); return widget;
            },
            computeSize() {return [440,800];}, setSize(value) {this.size=value;},
            onExecuted() {hooks.push("executed");}, onConfigure() {hooks.push("configured");},
            onSerialize() {hooks.push("serialized");}, onRemoved() {hooks.push("removed");},
        };
        window.preview=attachHTMLPreview(node);
    });
    return page;
}

async function show(page, html=viewer) {
    await page.evaluate(html => node.onExecuted({toolbox_html_preview:[{html,frame_count:3}]}), html);
    await page.frameLocator("main iframe").locator("#frame").waitFor();
}

test("inline iframe rotates, zooms and opens a responsive modal preview", async t => {
    const page = await fixture(t); await show(page);
    const frame = page.frameLocator("main iframe");
    assert.match(await page.locator("main").innerText(), /3 帧/);
    await frame.locator("#next").click();
    assert.match(await frame.locator("#status").innerText(), /^2 \/ 3/);
    const box = await frame.locator("#box").boundingBox();
    await page.mouse.move(box.x+100,box.y+80); await page.mouse.down();
    await page.mouse.move(box.x+108,box.y+80); await page.mouse.up();
    assert.match(await frame.locator("#status").innerText(), /^1 \/ 3/);
    await frame.locator("#box").press("+");
    assert.ok(+(await frame.locator("#frame").evaluate(x => x.style.getPropertyValue("--zoom"))) > 1);
    await page.getByRole("button",{name:"放大预览",exact:true}).click();
    const large = page.frameLocator("dialog iframe");
    await large.locator("#next").click();
    assert.match(await large.locator("#status").innerText(), /^2 \/ 3/);
    await page.setViewportSize({width:390,height:740});
    assert.equal(await page.locator("dialog").evaluate(x => x.scrollWidth <= x.clientWidth), true);
    await page.getByRole("button", {name:"关闭",exact:true}).click();
    await page.locator("dialog").waitFor({state:"detached"});
    assert.equal(await page.locator("dialog").count(), 0);
});

test("iframe isolation, replacement, workflow serialization and removal", async t => {
    const page = await fixture(t); await show(page);
    const sandbox = await page.locator("main iframe").getAttribute("sandbox");
    assert.equal(sandbox,"allow-scripts");
    const check = await page.frameLocator("main iframe").locator("body").evaluate(() => {
        try {return parent.document === document;} catch {return "isolated";}
    });
    assert.equal(check,"isolated");
    const saved = await page.evaluate(() => {
        const info={widgets_values:["test","should-not-save-html"]};
        node.onSerialize(info); node.onConfigure();
        return {info,size:node.size,value:node.widgets.at(-1).serializeValue()};
    });
    assert.deepEqual(saved.info.widgets_values,["test"]);
    assert.deepEqual(saved.size,[440,800]);
    assert.equal(saved.value,undefined);
    await page.getByRole("button",{name:"放大预览",exact:true}).click();
    await page.evaluate(() => node.onExecuted({toolbox_html_preview:[{html:'<!doctype html><p id="updated">Updated preview</p>'}]}));
    await page.frameLocator("main iframe").locator("#updated").waitFor();
    await page.frameLocator("dialog iframe").locator("#updated").waitFor();
    await page.evaluate(() => node.onRemoved());
    assert.equal(await page.locator("iframe, dialog").count(),0);
    assert.deepEqual(await page.evaluate(() => hooks),["executed","serialized","configured","executed","removed"]);
});
