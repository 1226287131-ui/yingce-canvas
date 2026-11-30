import { fitImageNodeSize, fitNodeSize } from "@/lib/canvas/canvas-node-size";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { CanvasNodeType, type CanvasNodeData, type Position } from "@/types/canvas";

export const CANVAS_UPLOAD_ACCEPT = "image/*,video/*,audio/*,.mp3,.wav,text/plain,text/markdown,.txt,.md,.markdown";
export function isTextUploadFile(file: Pick<File, "name" | "type">) {
    return /\.(txt|md|markdown)$/i.test(file.name) || file.type === "text/plain" || file.type === "text/markdown";
}
export function uploadNodeType(file: Pick<File, "name" | "type">) {
    if (file.type.startsWith("image/")) return CanvasNodeType.Image;
    if (file.type.startsWith("video/")) return CanvasNodeType.Video;
    if (file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name)) return CanvasNodeType.Audio;
    if (isTextUploadFile(file)) return CanvasNodeType.Text;
    return null;
}
export function uploadPercent(loaded: number, total: number): number | undefined {
    if (!Number.isFinite(loaded) || !Number.isFinite(total) || total <= 0) return undefined;
    return Math.round(Math.min(1, Math.max(0, loaded / total)) * 100);
}
export function uploadVeilOpacity(percent = 0) {
    return 1 - Math.min(100, Math.max(0, percent)) / 100 * 0.9;
}

/** Reserve the complete batch before decoding or uploading any file. */
export function createBatchUploadPlaceholders(files: File[], center: Position): CanvasNodeData[] {
    const columns = Math.min(3, files.length);
    if (!columns) return [];
    const gap = 64;
    const nodes = files.map((file) => {
        const type = uploadNodeType(file);
        if (!type) throw new Error("请选择图片、视频、音频或 TXT / Markdown 文件");
        const size = type === CanvasNodeType.Image || type === CanvasNodeType.Video
            ? { width: 720, height: 520 } : NODE_DEFAULT_SIZE[type];
        return {
            id: `upload-${crypto.randomUUID()}`, type, title: file.name,
            width: size.width, height: size.height, position: { x: 0, y: 0 },
            metadata: { fileUpload: "uploading", bytes: file.size, mimeType: file.type },
        } satisfies CanvasNodeData;
    });
    const columnWidths = Array.from({ length: columns }, (_, column) => Math.max(...nodes.filter((_, index) => index % columns === column).map((node) => node.width)));
    const rowHeights = Array.from({ length: Math.ceil(nodes.length / columns) }, (_, row) => Math.max(...nodes.slice(row * columns, (row + 1) * columns).map((node) => node.height)));
    const left = center.x - (columnWidths.reduce((sum, width) => sum + width, 0) + gap * (columns - 1)) / 2;
    const top = center.y - (rowHeights.reduce((sum, height) => sum + height, 0) + gap * (rowHeights.length - 1)) / 2;
    return nodes.map((node, index) => {
        const column = index % columns, row = Math.floor(index / columns);
        return { ...node, position: {
            x: left + columnWidths.slice(0, column).reduce((sum, width) => sum + width + gap, 0) + (columnWidths[column] - node.width) / 2,
            y: top + rowHeights.slice(0, row).reduce((sum, height) => sum + height + gap, 0) + (rowHeights[row] - node.height) / 2,
        } };
    });
}

/** Decode into the reserved cell without moving the batch or overwriting user resizing. */
export function resolveBatchUploadPlaceholder(current: CanvasNodeData, reserved: CanvasNodeData, decoded: CanvasNodeData): CanvasNodeData {
    const scale = Math.min(1, reserved.width / decoded.width, reserved.height / decoded.height);
    const resized = current.width !== reserved.width || current.height !== reserved.height;
    const width = resized ? current.width : decoded.width * scale;
    const height = resized ? current.height : decoded.height * scale;
    return { ...current, width, height,
        position: { x: current.position.x + (current.width - width) / 2, y: current.position.y + (current.height - height) / 2 },
        metadata: { ...current.metadata, ...decoded.metadata },
    };
}

export async function createFileUploadPlaceholder(id: string, file: File, position: Position) {
    const type = uploadNodeType(file);
    if (!type) throw new Error("请选择图片、视频、音频或 TXT / Markdown 文件");
    if (type === CanvasNodeType.Image) return createImageUploadPlaceholder(id, file, position, await readUploadImageSize(file));
    const size = type === CanvasNodeType.Video ? fitNodeSize(...await readUploadVideoSize(file)) : NODE_DEFAULT_SIZE[type];
    return {
        id, type, title: file.name, ...size,
        position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
        metadata: { fileUpload: "uploading", bytes: file.size, mimeType: file.type },
    } satisfies CanvasNodeData;
}

async function readUploadVideoSize(file: File): Promise<[number, number]> {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    try {
        return await new Promise((resolve, reject) => {
            const timer = window.setTimeout(() => reject(new Error("视频尺寸读取超时，请确认文件可播放")), 15000);
            video.onloadedmetadata = () => {
                window.clearTimeout(timer);
                if (video.videoWidth && video.videoHeight) resolve([video.videoWidth, video.videoHeight]);
                else reject(new Error("无法读取视频尺寸"));
            };
            video.onerror = () => { window.clearTimeout(timer); reject(new Error("无法读取视频，请确认格式受浏览器支持")); };
            video.preload = "metadata";
            video.src = url;
        });
    } finally {
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(url);
    }
}

// 不使用 readImageMeta 的默认尺寸兜底：上传占位必须来自实际解码尺寸。
export async function readUploadImageSize(file: File): Promise<{ width: number; height: number }> {
    const url = URL.createObjectURL(file);
    const image = new Image();
    try {
        image.src = url;
        await image.decode();
        if (!image.naturalWidth || !image.naturalHeight) throw new Error("无法读取图片尺寸，请重新选择图片");
        return { width: image.naturalWidth, height: image.naturalHeight };
    } finally {
        URL.revokeObjectURL(url);
    }
}

export function createImageUploadPlaceholder(id: string, file: Pick<File, "name" | "size" | "type">, position: Position, naturalSize: { width: number; height: number }): CanvasNodeData {
    const size = fitImageNodeSize(naturalSize.width, naturalSize.height);
    return {
        id, type: CanvasNodeType.Image, title: file.name,
        position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
        ...size,
        metadata: { fileUpload: "uploading", naturalWidth: naturalSize.width, naturalHeight: naturalSize.height, bytes: file.size, mimeType: file.type },
    };
}

export function interruptFileUpload(node: CanvasNodeData): CanvasNodeData {
    if (node.metadata?.fileUpload !== "uploading") return node;
    return { ...node, metadata: { ...node.metadata, fileUpload: "error", fileUploadProgress: undefined, errorDetails: "上传已中断，请重新选择文件上传" } };
}
