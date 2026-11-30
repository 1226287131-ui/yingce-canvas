import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import type { ReactNode } from "react";
import type { CanvasResourceReference } from "../src/lib/canvas/canvas-resource-references";

const dom = new Window({ url: "http://localhost/" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement, HTMLTextAreaElement: dom.HTMLTextAreaElement,
    Element: dom.Element, Node: dom.Node, SVGElement: dom.SVGElement,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    ResizeObserver: class { observe() {} disconnect() {} },
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MentionMenu } = await import("../src/components/canvas/canvas-mention-menu");
const { CanvasResourceMentionTextarea } = await import("../src/components/canvas/canvas-resource-mention-textarea");
const image: CanvasResourceReference = { id: "image", nodeId: "image", kind: "image", label: "图片1", title: "参考图", active: true };
const asset: CanvasResourceReference = { ...image, id: "asset", assetId: "asset", category: "material", label: "素材图片" };
const disposers: (() => Promise<void>)[] = [];

function fixture(inModal = true) {
    const layer = document.createElement("div");
    layer.className = inModal ? "ant-modal-wrap" : "page";
    layer.innerHTML = '<div class="ant-modal-container" style="overflow:hidden"><textarea></textarea><div data-root></div></div>';
    document.body.append(layer);
    const anchor = layer.querySelector("textarea")!;
    const host = layer.querySelector<HTMLElement>("[data-root]")!;
    const root = createRoot(host);
    disposers.push(async () => { await act(async () => root.unmount()); layer.remove(); });
    return {
        layer, anchor, host,
        render: async (content: ReactNode) => { await act(async () => root.render(content)); },
    };
}
function menu(anchor: HTMLTextAreaElement, overrides: Partial<Parameters<typeof MentionMenu>[0]> = {}) {
    return <MentionMenu anchor={anchor} connectedReferences={[image]} assetReferences={[asset]} filteredReferences={[image]}
        query="" cursorOffset={0} preferredWidth={320} onQueryChange={() => {}} onClose={() => {}} onSelect={() => {}} {...overrides} />;
}
function key(target: Element, value: string) {
    target.dispatchEvent(new dom.KeyboardEvent("keydown", { key: value, bubbles: true }));
}
afterEach(async () => { for (const dispose of disposers.splice(0)) await dispose(); });
afterAll(() => {
    dom.happyDOM.abort();
    for (const [key, value] of originals) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
    }
});

test("ordinary editors keep the mention menu on the page layer", async () => {
    const view = fixture(false);
    await view.render(menu(view.anchor));
    expect(document.querySelector("[data-canvas-resource-mention-menu]")?.parentElement).toBe(document.body);
});

test("each modal owns its menu outside the clipped content shell", async () => {
    const first = fixture(), second = fixture();
    await first.render(menu(first.anchor));
    await second.render(menu(second.anchor));
    for (const view of [first, second]) {
        const popup = view.layer.querySelector("[data-canvas-resource-mention-menu]")!;
        expect(popup.parentElement).toBe(view.layer);
        expect(view.layer.querySelector(".ant-modal-container")?.contains(popup)).toBe(false);
    }
});

test("modal menu browses asset categories and selects once with pointer and click", async () => {
    const view = fixture(), select = mock(() => {});
    await view.render(menu(view.anchor, { onSelect: select }));
    await act(async () => view.layer.querySelector<HTMLButtonElement>(".canvas-resource-mention-folder")!.click());
    const item = view.layer.querySelector<HTMLButtonElement>(".canvas-resource-mention-item")!;
    expect(item.textContent).toContain(asset.label);
    await act(async () => {
        item.dispatchEvent(new dom.PointerEvent("pointerdown", { bubbles: true }));
        item.click();
    });
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(asset);
});

test("modal search supports Enter selection and Escape returning focus", async () => {
    const view = fixture(), select = mock(() => {}), close = mock(() => {});
    await view.render(menu(view.anchor, { query: "图片", onSelect: select, onClose: close }));
    const search = view.layer.querySelector<HTMLInputElement>("[aria-label='搜索引用素材']")!;
    search.focus();
    await act(async () => key(search, "Enter"));
    expect(select).toHaveBeenCalledWith(image);
    await act(async () => key(search, "Escape"));
    expect(close).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(view.anchor);
});

test("smart reference suggestions use the same modal layer and insert on Tab", async () => {
    const view = fixture(), change = mock(() => {});
    await view.render(<CanvasResourceMentionTextarea value="图片1" references={[image]} highlightLabels={false}
        autoLinkEnabled onChange={change} aria-label="提示词" />);
    const editor = view.host.querySelector("textarea")!;
    await act(async () => {
        editor.focus();
        editor.setSelectionRange(3, 3);
        editor.dispatchEvent(new dom.KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
    });
    const suggestion = view.layer.querySelector<HTMLButtonElement>("[aria-label='引用图片1']")!;
    expect(suggestion).not.toBeNull();
    expect(suggestion.parentElement).toBe(view.layer);
    await act(async () => key(editor, "Tab"));
    expect(change).toHaveBeenCalledWith("@图片1 ");
});
