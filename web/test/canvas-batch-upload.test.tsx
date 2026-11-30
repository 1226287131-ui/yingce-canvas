import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { DragEvent } from "react";
import type { CanvasNodeData } from "../src/types/canvas";

const dom = new Window({ url: "http://localhost/" });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [key, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { App } = await import("antd");
const upload = await import("../src/lib/canvas/canvas-file-upload");
const images = await import("../src/services/image-storage");
const media = await import("../src/services/file-storage");
const resources = await import("../src/services/api/resources");
const assets = await import("../src/services/project-asset-sync");
const { createCanvasStateWriter } = await import("../src/lib/canvas/canvas-editor-state");
const { useCanvasUpload } = await import("../src/pages/canvas/use-canvas-upload");
const { CanvasNodeType } = await import("../src/types/canvas");
const message = { error: mock(() => {}), warning: mock(() => {}), success: mock(() => {}) };
const appSpy = spyOn(App, "useApp").mockReturnValue({ message } as unknown as ReturnType<typeof App.useApp>);
const decodeSpy = spyOn(upload, "createFileUploadPlaceholder");
const imageSpy = spyOn(images, "uploadImage");
const mediaSpy = spyOn(media, "uploadMediaFile");
const resourceSpy = spyOn(resources, "uploadResourceFile");
const assetSpy = spyOn(assets, "ensureCanvasNodeAsset");
const disposers: (() => Promise<void>)[] = [];
const file = (name: string, type = "image/png") => new File(["test"], name, { type });
const files = (count: number) => Array.from({ length: count }, (_, index) => file(`${index}.png`));
const tick = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
function stored(name: string) {
    return { url: `/api/resources/${name}/file`, storageKey: `resource:${name}`, width: 1280, height: 720, bytes: 4, mimeType: "image/png" };
}
function noOverlap(nodes: CanvasNodeData[]) {
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        expect(a.position.x + a.width <= b.position.x || b.position.x + b.width <= a.position.x || a.position.y + a.height <= b.position.y || b.position.y + b.height <= a.position.y).toBe(true);
    }
}
async function fixture() {
    const nodes = { current: [] as CanvasNodeData[] };
    const selected = { current: new Set<string>() };
    let api!: ReturnType<typeof useCanvasUpload>;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const client = new QueryClient();
    const options: Parameters<typeof useCanvasUpload>[0] = {
        canvasId: "batch-upload", nodesRef: nodes, selectedNodeIdsRef: selected,
        getCanvasCenter: () => ({ x: 0, y: 0 }), screenToCanvas: (x, y) => ({ x: x * 2 + 100, y: y * 2 - 100 }),
        setNodes: createCanvasStateWriter(nodes, () => {}),
        setSelectedNodeIds: createCanvasStateWriter(selected, () => {}),
        setSelectedConnectionId: mock(() => {}), setContextMenu: mock(() => {}), setDialogNodeId: mock(() => {}),
    };
    function Harness() { api = useCanvasUpload(options); return null; }
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    disposers.push(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
    decodeSpy.mockImplementation(async (id, input, position) => upload.createImageUploadPlaceholder(id, input, position, { width: 1280, height: 720 }));
    imageSpy.mockImplementation(async (input) => stored((input as File).name));
    assetSpy.mockImplementation(async ({ node }) => ({ assetId: `asset-${node.id}` }) as Awaited<ReturnType<typeof assets.ensureCanvasNodeAsset>>);
    return { nodes, selected, options, api: () => api };
}
afterEach(async () => {
    for (const dispose of disposers.splice(0)) await dispose();
    for (const spy of [decodeSpy, imageSpy, mediaSpy, resourceSpy, assetSpy]) spy.mockReset();
});
afterAll(() => {
    for (const spy of [appSpy, decodeSpy, imageSpy, mediaSpy, resourceSpy, assetSpy]) spy.mockRestore();
    dom.happyDOM.abort();
    for (const [key, value] of originals) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
    }
});

test("reserves every file synchronously at the drop point while decoding is still pending", async () => {
    const view = await fixture();
    const gate = deferred<void>();
    decodeSpy.mockImplementation(async (id, input, position) => { await gate.promise; return upload.createImageUploadPlaceholder(id, input, position, { width: 800, height: 1600 }); });
    let pending!: Promise<boolean>;
    await act(async () => {
        pending = view.api().handleUploadFiles(files(7), { x: 3400, y: -500 });
        expect(view.nodes.current).toHaveLength(7);
        expect(imageSpy).not.toHaveBeenCalled();
        expect(view.selected.current.size).toBe(7);
        const left = Math.min(...view.nodes.current.map((node) => node.position.x));
        const right = Math.max(...view.nodes.current.map((node) => node.position.x + node.width));
        expect((left + right) / 2).toBe(3400);
        noOverlap(view.nodes.current);
        gate.resolve();
        expect(await pending).toBe(true);
    });
    noOverlap(view.nodes.current);
    for (const node of view.nodes.current) expect(node.width / node.height).toBeCloseTo(0.5);
});

test("runs four uploads concurrently, preserves file order and does not steal later selection", async () => {
    const view = await fixture();
    const gates = new Map<string, ReturnType<typeof deferred<ReturnType<typeof stored>>>>();
    imageSpy.mockImplementation((input) => {
        const gate = deferred<ReturnType<typeof stored>>();
        gates.set((input as File).name, gate);
        return gate.promise;
    });
    await act(async () => {
        const pending = view.api().handleUploadFiles(files(6));
        await tick();
        expect(gates.size).toBe(4);
        view.selected.current = new Set(["user-selection"]);
        gates.get("2.png")!.resolve(stored("2.png"));
        await tick();
        expect(gates.has("4.png")).toBe(true);
        gates.get("4.png")!.resolve(stored("4.png"));
        await tick();
        expect(gates.size).toBe(6);
        for (const [name, gate] of gates) gate.resolve(stored(name));
        expect(await pending).toBe(true);
    });
    expect(view.nodes.current.map((node) => node.title)).toEqual(files(6).map((input) => input.name));
    expect([...view.selected.current]).toEqual(["user-selection"]);
    expect(view.nodes.current.every((node) => !node.metadata?.fileUpload)).toBe(true);
    noOverlap(view.nodes.current);
});

test("multi-file drop uses transformed mouse coordinates instead of the viewport center", async () => {
    const view = await fixture();
    await act(async () => {
        view.api().handleDrop({ clientX: 500, clientY: 400, target: document.body,
            preventDefault() {}, stopPropagation() {},
            dataTransfer: { files: files(2), getData: () => "" },
        } as unknown as DragEvent<HTMLDivElement>);
        await tick();
    });
    const [a, b] = view.nodes.current;
    expect((a.position.x + a.width / 2 + b.position.x + b.width / 2) / 2).toBe(1100);
    expect(a.position.y + a.height / 2).toBe(700);
    noOverlap(view.nodes.current);
});

test("one corrupt file keeps its retryable slot and does not block later files", async () => {
    const view = await fixture();
    decodeSpy.mockImplementation(async (id, input, position) => {
        if (input.name === "0.png") throw new Error("corrupt image");
        return upload.createImageUploadPlaceholder(id, input, position, { width: 1920, height: 1080 });
    });
    await act(async () => { expect(await view.api().handleUploadFiles(files(6))).toBe(true); });
    expect(view.nodes.current).toHaveLength(6);
    expect(view.nodes.current[0].metadata?.fileUpload).toBe("error");
    expect(view.nodes.current[0].metadata?.errorDetails).toBe("corrupt image");
    expect(imageSpy).toHaveBeenCalledTimes(5);
    expect(view.nodes.current.slice(1).every((node) => node.metadata?.content)).toBe(true);
});

test("deleted queued slots are skipped and deletion during decoding cannot resurrect a node", async () => {
    const view = await fixture();
    const gate = deferred<void>();
    decodeSpy.mockImplementation(async (id, input, position) => { await gate.promise; return upload.createImageUploadPlaceholder(id, input, position, { width: 100, height: 100 }); });
    await act(async () => {
        const pending = view.api().handleUploadFiles(files(6));
        view.nodes.current = view.nodes.current.filter((_, index) => index !== 0 && index !== 5);
        gate.resolve();
        await pending;
    });
    expect(view.nodes.current.map((node) => node.title)).toEqual(["1.png", "2.png", "3.png", "4.png"]);
    expect(imageSpy).toHaveBeenCalledTimes(4);
});

test("mixed image, video, audio and text batches keep distinct slots and matching upload paths", async () => {
    const view = await fixture();
    decodeSpy.mockImplementation(async (id, input, position) => ({
        ...upload.createBatchUploadPlaceholders([input], position)[0], id,
    }));
    mediaSpy.mockImplementation(async (input) => ({ ...stored((input as File).name), mimeType: input.type }));
    resourceSpy.mockImplementation(async () => ({ id: "text-resource" }) as Awaited<ReturnType<typeof resources.uploadResourceFile>>);
    const inputs = [file("photo.png"), file("movie.mp4", "video/mp4"), file("voice.mp3", "audio/mpeg"), file("note.txt", "text/plain")];
    await act(async () => { expect(await view.api().handleUploadFiles(inputs)).toBe(true); });
    expect(view.nodes.current.map((node) => node.type)).toEqual([CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text]);
    expect(mediaSpy).toHaveBeenCalledTimes(2);
    expect(resourceSpy).toHaveBeenCalledTimes(1);
    expect(view.nodes.current[3].metadata?.content).toBe("test");
    noOverlap(view.nodes.current);
});

test("upload failure stays isolated and successful slots retain moves made during transfer", async () => {
    const view = await fixture();
    const gate = deferred<void>();
    imageSpy.mockImplementation(async (input) => {
        await gate.promise;
        if ((input as File).name === "1.png") throw new Error("upload rejected");
        return stored((input as File).name);
    });
    await act(async () => {
        const pending = view.api().handleUploadFiles(files(3));
        await tick();
        view.nodes.current = view.nodes.current.map((node, index) => index === 0 ? { ...node, position: { x: 8000, y: 9000 } } : node);
        gate.resolve();
        expect(await pending).toBe(true);
    });
    expect(view.nodes.current[0].position).toEqual({ x: 8000, y: 9000 });
    expect(view.nodes.current[1].metadata?.fileUpload).toBe("error");
    expect(view.nodes.current[1].metadata?.errorDetails).toBe("upload rejected");
    expect(view.nodes.current[2].metadata?.content).toBeTruthy();
});

test("single-file insertion and replacement keep their existing center and node identity", async () => {
    const view = await fixture();
    await act(async () => {
        const id = await view.api().createFileNode(file("one.png"), { x: 2500, y: 3500 });
        const node = view.nodes.current[0];
        expect(node.position.x + node.width / 2).toBe(2500);
        expect(node.position.y + node.height / 2).toBe(3500);
        expect(await view.api().replaceNodeMedia(id!, file("replacement.png"))).toBe(true);
        expect(view.nodes.current).toHaveLength(1);
        expect(view.nodes.current[0].id).toBe(id);
        expect(view.nodes.current[0].position).toEqual(node.position);
    });
});

test("late decoding preserves moved centers, user resizing and bounded extreme media", () => {
    const [reserved] = upload.createBatchUploadPlaceholders(files(1), { x: 1000, y: 2000 });
    const decoded = { ...reserved, width: 2000, height: 100, metadata: { naturalWidth: 20000, naturalHeight: 1000 } };
    const moved = { ...reserved, position: { x: reserved.position.x + 300, y: reserved.position.y - 100 } };
    const ready = upload.resolveBatchUploadPlaceholder(moved, reserved, decoded);
    expect(ready.width).toBeLessThanOrEqual(reserved.width);
    expect(ready.width / ready.height).toBeCloseTo(20);
    expect(ready.position.x + ready.width / 2).toBe(1300);
    expect(ready.position.y + ready.height / 2).toBe(1900);
    const resized = { ...moved, width: 300, height: 200 };
    const kept = upload.resolveBatchUploadPlaceholder(resized, reserved, decoded);
    expect(kept.position).toEqual(resized.position);
    expect([kept.width, kept.height]).toEqual([300, 200]);
});
