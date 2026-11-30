import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { ReactNode } from "react";

const dom = new Window({ url: "http://localhost/" });
const originals = new Map<string, PropertyDescriptor | undefined>();
type Outcome = "ok" | "error" | "decode-error" | "pending";
const outcomes = new Map<string, Outcome[]>();
const requests: string[] = [];
class TestImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
    decoding = "auto";
    outcome: Outcome = "ok";
    set src(value: string) {
        if (!value) return;
        requests.push(value);
        this.outcome = outcomes.get(value)?.shift() || "ok";
        if (this.outcome === "pending") return;
        queueMicrotask(() => {
            if (this.outcome === "error") return this.onerror?.();
            this.complete = true;
            this.naturalWidth = 1280;
            this.naturalHeight = 720;
            this.onload?.();
        });
    }
    decode() { return this.outcome === "decode-error" ? Promise.reject(new Error("decode failed")) : Promise.resolve(); }
    removeAttribute() { this.onload = this.onerror = null; }
}
for (const [key, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    SVGElement: dom.SVGElement, getComputedStyle: dom.getComputedStyle.bind(dom),
    Image: TestImage,
    // Simulate an observer that never reports the transformed canvas intersecting.
    IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ImageContent, RetainedCanvasImage } = await import("../src/components/canvas/canvas-node-media-content");
const resources = await import("../src/services/api/resources");
const imageStorage = await import("../src/services/image-storage");
const { canvasThemes } = await import("../src/lib/canvas-theme");
const { CanvasNodeType } = await import("../src/types/canvas");
const { setActiveUserScope } = await import("../src/lib/user-scope");
const { prepareCanvasImage, canvasImagePreparationStats } = await import("../src/services/canvas-image-loader");
let sequence = 0;
const access = (url: string) => ({ url, originalWidth: 1280, originalHeight: 720 });
const accessSpy = spyOn(resources, "getResourceAccess");
const resolveSpy = spyOn(imageStorage, "resolveImageUrl");
const disposers: (() => Promise<void>)[] = [];

async function fixture() {
    setActiveUserScope(`image-display-${++sequence}`);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    disposers.push(async () => { await act(async () => root.unmount()); host.remove(); });
    return {
        host,
        render: async (content: ReactNode) => { await act(async () => { root.render(content); }); },
        image: () => host.querySelector("img")!,
    };
}
function imageContent(renderLOD: "full" | "preview" | "shell", storageKey = "resource:test", content = "/original.png") {
    return <ImageContent node={{ id: "image", type: CanvasNodeType.Image, title: "uploaded.png", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { storageKey, content, status: "success" } }}
        renderLOD={renderLOD} theme={canvasThemes.dark} isBatchRoot={false} batchCount={0} batchExpanded={false} batchOpening={false} batchRecovering={false} />;
}
function retained(identity: string, src: string, storageKey?: string) {
    return <RetainedCanvasImage identity={identity} src={src} storageKey={storageKey} fallbackSrc="" originalSize={{}}
        alt="image" fitToImage={() => {}} className="" loading={false} theme={canvasThemes.dark} />;
}
afterEach(async () => {
    for (const dispose of disposers.splice(0)) await dispose();
    accessSpy.mockReset(); resolveSpy.mockReset();
    outcomes.clear(); requests.length = 0;
    expect(canvasImagePreparationStats().active).toBe(0);
    expect(canvasImagePreparationStats().queued).toBe(0);
});
afterAll(() => {
    accessSpy.mockRestore(); resolveSpy.mockRestore();
    dom.happyDOM.abort();
    for (const [key, value] of originals) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
    }
});

for (const lod of ["full", "preview"] as const) {
    test(`${lod} image displays without a second intersection notification`, async () => {
        accessSpy.mockResolvedValue(access("/thumbnail.png") as Awaited<ReturnType<typeof resources.getResourceAccess>>);
        const view = await fixture();
        await view.render(imageContent(lod));
        expect(accessSpy).toHaveBeenCalledWith("resource:test", "display", "thumbnail");
        expect(view.image().getAttribute("src")).toBe("/thumbnail.png");
        expect(view.image().style.visibility).toBe("visible");
    });
}
test("shell defers loading until the image enters the rendered viewport", async () => {
    accessSpy.mockResolvedValue(access("/visible.png") as Awaited<ReturnType<typeof resources.getResourceAccess>>);
    const view = await fixture();
    await view.render(imageContent("shell"));
    expect(accessSpy).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    await view.render(imageContent("full"));
    expect(view.image().getAttribute("src")).toBe("/visible.png");
    await view.render(imageContent("preview"));
    expect(view.image().getAttribute("src")).toBe("/visible.png");
});
test("persisted local image recovers its file instead of using an expired blob URL", async () => {
    resolveSpy.mockResolvedValue("blob:recovered");
    const view = await fixture();
    await view.render(imageContent("full", "image:local", "blob:previous-page"));
    expect(resolveSpy).toHaveBeenCalledWith("image:local", "blob:previous-page");
    expect(view.image().getAttribute("src")).toBe("blob:recovered");
});
test("a failed image refreshes access and retries even when the URL is unchanged", async () => {
    const src = "/transient.png";
    outcomes.set(src, ["error", "ok"]);
    accessSpy.mockResolvedValue(access(src) as Awaited<ReturnType<typeof resources.getResourceAccess>>);
    const view = await fixture();
    await view.render(retained("transient", src, "resource:test"));
    expect(accessSpy).toHaveBeenCalledWith("resource:test", "display", "original", "", { forceRefresh: true });
    expect(requests.filter((value) => value === src)).toHaveLength(2);
    expect(view.image().getAttribute("src")).toBe(src);
});
test("loaded images remain displayable if the optional decode API rejects", async () => {
    const view = await fixture();
    outcomes.set("/decoder.png", ["decode-error"]);
    await view.render(retained("decoder", "/decoder.png"));
    expect(view.image().getAttribute("src")).toBe("/decoder.png");
    outcomes.set("/broken.png", ["error"]);
    await expect(prepareCanvasImage("/broken.png", new AbortController().signal)).rejects.toThrow("图片加载失败");
});
test("changing image identity cancels obsolete work without leaking the image queue", async () => {
    const view = await fixture();
    outcomes.set("/pending.png", ["pending"]);
    await view.render(retained("old", "/pending.png"));
    expect(canvasImagePreparationStats().active).toBe(1);
    await view.render(retained("new", "/replacement.png"));
    expect(view.image().getAttribute("src")).toBe("/replacement.png");
    expect(canvasImagePreparationStats().active).toBe(0);
});
