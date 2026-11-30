// Only bound preparation, never the model's generation time. A late result must
// not resume the caller and submit a paid task after cancellation or timeout.
export function runGenerationPreparation<T>(operation: (signal: AbortSignal) => Promise<T>, { signal, stage, timeoutMs = 60_000 }: { signal?: AbortSignal; stage: string; timeoutMs?: number }): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        const finish = (error?: unknown, value?: T) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
            if (error !== undefined) {
                controller.abort();
                reject(error);
            } else resolve(value as T);
        };
        const cancel = () => finish(new DOMException("Aborted", "AbortError"));
        if (signal?.aborted) return cancel();
        signal?.addEventListener("abort", cancel, { once: true });
        timer = setTimeout(() => finish(new Error(`${stage}超时，尚未提交生成任务。请检查素材和网络后重试。`)), timeoutMs);
        Promise.resolve()
            .then(() => {
                if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
                return operation(controller.signal);
            })
            .then(
                (value) => finish(undefined, value),
                (error) => finish(error),
            );
    });
}
