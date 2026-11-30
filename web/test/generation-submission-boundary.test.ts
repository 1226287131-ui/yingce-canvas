import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { createGenerationTask, type GenerationTask } from "../src/services/api/task-center";
import { http, ApiError } from "../src/services/api/request";
import { generationErrorMessage } from "../src/lib/generation-error";
import { submitBackendGenerationTask, type GenerationTaskDependencies } from "../src/services/api/generation-task";
import { createModelChannel, defaultConfig, encodeChannelModel } from "../src/stores/use-config-store";

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
    for (const spy of spies.splice(0).reverse()) spy.mockRestore();
});
const channel = createModelChannel({
    id: "vision",
    baseUrl: "https://example.com/v1",
    apiKey: "test",
    interfaceType: "openai-chat",
    models: ["vision-test"],
    modelCosts: [{ model: "vision-test", capability: "text", protocol: "openai-chat", billingMode: "fixed_request", unitPriceMicrocredits: 1 }],
});
const config = { ...defaultConfig, channels: [channel], model: encodeChannelModel(channel.id, "vision-test") };
const task = { id: "accepted", status: "queued", type: "canvas_text", prompt: "describe", attempts: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as GenerationTask;
function dependencies(): GenerationTaskDependencies {
    return { createTask: mock(async () => task), waitTask: mock(async () => task), createId: () => "operation" };
}

test("creating a task uses a bounded HTTP request with the caller's cancellation signal", async () => {
    const signal = new AbortController().signal;
    const post = spyOn(http, "post").mockRejectedValue(new ApiError("bad request", { status: 400 }));
    spies.push(post);
    await expect(createGenerationTask({ prompt: "describe" }, signal)).rejects.toThrow("bad request");
    expect(post).toHaveBeenCalledWith("/tasks", { prompt: "describe" }, { signal, timeout: 45_000 });
});

test("lost submission confirmation warns about duplicate billing and never resends", async () => {
    const post = spyOn(http, "post").mockRejectedValue(new ApiError("timeout of 45000ms exceeded"));
    spies.push(post);
    let failure: unknown;
    try {
        await createGenerationTask({ prompt: "describe" });
    } catch (error) {
        failure = error;
    }
    expect(post).toHaveBeenCalledTimes(1);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).retryable).toBe(false);
    expect(generationErrorMessage(failure)).toContain("任务中心");
    expect(generationErrorMessage(failure)).toContain("重复提交和扣费");
});

test("cancelling an HTTP submission preserves AbortError", async () => {
    const controller = new AbortController();
    controller.abort();
    const post = spyOn(http, "post").mockRejectedValue(new DOMException("Aborted", "AbortError"));
    spies.push(post);
    await expect(createGenerationTask({ prompt: "describe" }, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});

test("stored image references submit their resource key directly and propagate cancellation", async () => {
    const deps = dependencies();
    const signal = new AbortController().signal;
    const result = await submitBackendGenerationTask({ mode: "text", prompt: "describe", config, signal, referenceImages: [{ id: "image", name: "ref.png", type: "image/png", dataUrl: "", storageKey: "resource:stored-image" }] }, deps);
    expect(result.id).toBe("accepted");
    const [input, receivedSignal] = (deps.createTask as ReturnType<typeof mock>).mock.calls[0];
    expect(receivedSignal).toBe(signal);
    expect(input.input.referenceImages[0].storageKey).toBe("resource:stored-image");
});

test("reference reads respect cancellation and cannot create a late task", async () => {
    const deps = dependencies();
    const controller = new AbortController();
    let complete!: (response: Response) => void;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
        () =>
            new Promise<Response>((resolve) => {
                complete = resolve;
            }),
    );
    spies.push(fetchSpy);
    const pending = submitBackendGenerationTask({ mode: "text", prompt: "describe", config, signal: controller.signal, referenceImages: [{ id: "image", name: "ref.png", type: "image/png", dataUrl: "blob:test" }] }, deps);
    for (let index = 0; index < 10; index++) await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    complete(new Response(new Blob(["image"], { type: "image/png" })));
    for (let index = 0; index < 20; index++) await Promise.resolve();
    expect(deps.createTask).not.toHaveBeenCalled();
});

test("bad media responses fail before a generation task is created", async () => {
    const deps = dependencies();
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response("missing", { status: 404 }));
    spies.push(fetchSpy);
    await expect(submitBackendGenerationTask({ mode: "text", prompt: "describe", config, referenceImages: [{ id: "image", name: "ref.png", type: "image/png", dataUrl: "blob:missing" }] }, deps)).rejects.toThrow("参考素材读取失败");
    expect(deps.createTask).not.toHaveBeenCalled();
});
