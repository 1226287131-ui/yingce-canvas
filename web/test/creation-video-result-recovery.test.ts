import { expect, test } from "bun:test";
import { reconcileCreationTaskMessages } from "../src/pages/create/creation-conversations";
import type { CreationConversation } from "../src/pages/create/creation-types";
import type { GenerationTask } from "../src/services/api/task-center";

const runtime = {} as Parameters<typeof reconcileCreationTaskMessages>[0];
const conversations: CreationConversation[] = [{
    id: "conversation", title: "video", updatedAt: "2026-12-16T01:12:00Z",
    messages: [{ id: "message", role: "assistant", mode: "video", content: "生成失败", status: "error", error: "模型服务处理失败", generationErrorCode: "provider_request_failed", taskIds: ["task"], createdAt: "2026-12-16T01:12:00Z" }],
}];
const task: GenerationTask = {
    id: "task", type: "canvas_video", status: "succeeded", prompt: "video", attempts: 1,
    createdAt: "2026-12-16T01:12:00Z", updatedAt: "2026-12-16T01:26:00Z",
};

test("restores a failed video message from the persisted successful task", () => {
    const restored = reconcileCreationTaskMessages(runtime, conversations, [{ ...task, creationResultStorageKeys: ["resource:video"], creationResultUrls: ["blob:video"] }]);
    expect(restored[0].messages[0]).toMatchObject({ status: "done", content: "视频已生成", resultStorageKeys: ["resource:video"], resultUrls: ["blob:video"] });
    expect(restored[0].messages[0].error).toBeUndefined();
    expect(restored[0].messages[0].generationErrorCode).toBeUndefined();
});

test("restores a video using its stable storage key", () => {
    const restored = reconcileCreationTaskMessages(runtime, conversations, [{ ...task, creationResultStorageKeys: ["resource:video"] }]);
    expect(restored[0].messages[0].status).toBe("done");
});

test("keeps failed and running tasks stable while waiting for results", () => {
    for (const status of ["running", "failed"] as const) {
        expect(reconcileCreationTaskMessages(runtime, conversations, [{ ...task, status }])).toBe(conversations);
    }
});

test("keeps explicit cancellation and completed messages stable", () => {
    for (const status of ["cancelled", "done"] as const) {
        const current = [{ ...conversations[0], messages: [{ ...conversations[0].messages[0], status }] }];
        expect(reconcileCreationTaskMessages(runtime, current, [{ ...task, creationResultStorageKeys: ["resource:video"] }])).toBe(current);
    }
});
