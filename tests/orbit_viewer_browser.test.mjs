import {test, before, after} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, writeFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {chromium} from "playwright";

let browser, directory, url;
before(async () => {
    directory = await mkdtemp(join(tmpdir(), "toolbox-orbit-"));
    const template = await readFile(new URL("../nodes/orbit_viewer.html", import.meta.url), "utf8");
    const frames = ["red", "green", "blue"].map(color => "data:image/svg+xml;base64," + Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="${color}"/></svg>`).toString("base64"));
    const file = join(directory, "viewer.html");
    await writeFile(file, template.replace("__TOOLBOX_FRAMES__", JSON.stringify(frames)).replaceAll("__TOOLBOX_TITLE__", "360 测试"));
    url = pathToFileURL(file).href;
    browser = await chromium.launch({headless:true});
});
after(async () => {await browser?.close(); await rm(directory, {recursive:true, force:true});});

async function fixture(t, options={}) {
    const page = await browser.newPage(options); t.after(() => page.close());
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("frame").naturalWidth > 0);
    return page;
}

test("offline drag wrapping, slider, keyboard, zoom, autoplay and reset", async t => {
    const page = await fixture(t, {viewport:{width:1000,height:700}});
    await page.mouse.move(300, 200); await page.mouse.down();
    await page.mouse.move(308, 200); await page.mouse.up();
    assert.match(await page.locator("#status").innerText(), /^3 \/ 3/);
    await page.locator("#box").press("ArrowRight");
    assert.match(await page.locator("#status").innerText(), /^1 \/ 3/);
    await page.locator("#scrub").fill("1");
    assert.match(await page.locator("#status").innerText(), /^2 \/ 3/);
    await page.mouse.move(500,200); await page.mouse.wheel(0,-100);
    await page.waitForFunction(() => +document.getElementById("frame").style.getPropertyValue("--zoom") > 1);
    await page.locator("#play").click();
    await page.waitForFunction(() => document.getElementById("scrub").value !== "1");
    await page.locator("#reset").click();
    assert.equal(await page.locator("#play").getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("#scrub").inputValue(), "0");
    assert.equal(await page.locator("#frame").evaluate(x => x.style.getPropertyValue("--zoom")), "1");
});

test("touch rotation, cancellation and mobile controls stay within viewport", async t => {
    const page = await fixture(t, {viewport:{width:390,height:720},hasTouch:true,isMobile:true});
    // Use a real touch sequence so the browser also exercises pointer capture.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {type:"touchStart",touchPoints:[{x:200,y:200}]});
    await cdp.send("Input.dispatchTouchEvent", {type:"touchMove",touchPoints:[{x:160,y:200}]});
    await cdp.send("Input.dispatchTouchEvent", {type:"touchEnd",touchPoints:[]});
    assert.notEqual(await page.locator("#scrub").inputValue(), "0");
    assert.equal(await page.locator("#box").evaluate(x => x.classList.contains("dragging")), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("optional real video HTML opens offline with all JPEGs intact", {skip:!process.env.ORBIT_HTML}, async t => {
    const page = await browser.newPage(); t.after(() => page.close());
    const requests = [];
    page.on("request", request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    await page.goto(pathToFileURL(process.env.ORBIT_HTML).href);
    const result = await page.evaluate(async () => {
        const data = await Promise.all(frames.map(src => new Promise(resolve => {
            const image = new Image(); image.onload = () => resolve([image.naturalWidth,image.naturalHeight]);
            image.onerror = () => resolve(null); image.src = src;
        })));
        return {data, count:frames.length};
    });
    assert.ok(result.count >= 2);
    assert.ok(result.data.every(size => size?.[0] > 0 && size[1] > 0));
    assert.deepEqual(requests, []);
});
