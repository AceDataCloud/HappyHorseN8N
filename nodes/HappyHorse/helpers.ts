import { NodeApiError, NodeOperationError } from "n8n-workflow";
import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  JsonObject,
} from "n8n-workflow";

export function object(value: unknown): IDataObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as IDataObject)
    : {};
}
export function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${label} is required`);
  return value.trim();
}
export function integer(
  value: unknown,
  label: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    throw new Error(`${label} must be an integer from ${min} to ${max}`);
  return value;
}
export function choice(
  value: unknown,
  label: string,
  values: string[],
): string {
  const text = requiredText(value, label);
  if (!values.includes(text))
    throw new Error(`Select a supported ${label.toLowerCase()}`);
  return text;
}
export function publicUrl(
  value: unknown,
  label: string,
  allowData = false,
): string {
  const text = requiredText(value, label);
  if (
    allowData &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$/.test(text)
  )
    return text;
  if (!URL.canParse(text))
    throw new Error(`${label} must be an HTTP or HTTPS URL`);
  const url = new URL(text);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  )
    throw new Error(
      `${label} must be an HTTP or HTTPS URL without credentials`,
    );
  return text;
}
export function imageUrls(
  value: unknown,
  min: number,
  max: number,
  allowData = false,
): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value
          .split(/\r?\n/)
          .map((v) => v.trim())
          .filter(Boolean)
      : [];
  if (values.length < min || values.length > max)
    throw new Error(`Provide ${min} to ${max} image URLs, one per line`);
  return values.map((v) => publicUrl(v, "Image URL", allowData));
}
export function taskIds(value: unknown): string[] {
  const ids = requiredText(value, "Task IDs")
    .split(/[,\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
  if (!ids.length || ids.length > 50)
    throw new Error("Provide between 1 and 50 task IDs");
  return ids;
}
export function sameTaskId(left: string, right: string): boolean {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  return uuid.test(left) && uuid.test(right)
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}
export function callback(options: IDataObject, body: IDataObject): void {
  if (options.callbackUrl) {
    const url = publicUrl(options.callbackUrl, "Callback URL");
    if (!url.startsWith("https://"))
      throw new Error("Callback URL must use HTTPS");
    body.callback_url = url;
  }
}
export function taskResult(record: IDataObject): IDataObject {
  const response = object(record.response);
  const data = response.data ?? (typeof response.video_url === "string"
    ? { video_url: response.video_url }
    : null);
  const items = Array.isArray(data) ? data : data ? [data] : [];
  const states = [
    record.state,
    record.status,
    response.state,
    response.status,
    ...items.flatMap((item) => [object(item).state, object(item).status]),
  ]
    .filter((state): state is string => typeof state === "string" && !!state)
    .map((state) => state.toLowerCase());
  const active = states.some((state) =>
    ["pending", "queued", "running", "processing", "in_progress", "submitted"].includes(state),
  );
  const error = response.error ?? record.error;
  const hasError = error !== null && typeof error === "object"
    ? Object.keys(error).length > 0
    : Boolean(error);
  const finishedAt = typeof record.finished_at === "number" && Number.isFinite(record.finished_at);
  const failed = hasError || states.some((state) =>
    ["failed", "error", "cancelled", "canceled", "rejected"].includes(state),
  ) || (finishedAt && (response.success === false || record.success === false));
  const successSignal = response.success === true || record.success === true || states.some((state) =>
    ["succeeded", "success", "completed", "complete", "succeed", "finished"].includes(state),
  );
  const hasVideo = items.some((item) => {
    const url = object(item).video_url;
    return typeof url === "string" && /^https?:\/\//i.test(url);
  });
  const terminal = finishedAt && !failed && !active && successSignal;
  const missingVideo = terminal && !hasVideo;
  const complete = terminal && hasVideo;
  return {
    taskId: record.id ?? record.task_id ?? "",
    status: failed || missingVideo ? "failed" : complete ? "succeeded" : "processing",
    finished: failed || missingVideo || complete,
    successful: failed || missingVideo ? false : complete ? true : null,
    data: complete ? data : null,
    error: missingVideo
      ? { code: "missing_video", message: "The completed task did not return a video URL." }
      : failed ? error ?? { code: "task_failed", message: "The task failed; inspect its task or trace ID." } : null,
    traceId: record.trace_id ?? response.trace_id ?? null,
    cost: response.cost ?? null,
  };
}
export function submissionResult(response: IDataObject): IDataObject {
  if (typeof response.task_id !== "string" || !response.task_id)
    throw new Error("The service did not return a task ID");
  return {
    taskId: response.task_id,
    status: "submitted",
    finished: false,
    successful: null,
    traceId: response.trace_id ?? null,
  };
}
export async function request(
  context: IExecuteFunctions,
  credential: string,
  endpoint: string,
  body: IDataObject,
  method: "GET" | "POST" = "POST",
  headers: IDataObject = {},
): Promise<IDataObject> {
  let response: unknown;
  try {
    response = await context.helpers.httpRequestWithAuthentication.call(
      context,
      credential,
      {
        method,
        url: `https://api.acedata.cloud${endpoint}`,
        ...(method === "GET" ? { qs: body } : { body }),
        headers,
        json: true,
        disableFollowRedirect: true,
        timeout: 60000,
      },
    );
  } catch (error) {
    throw new NodeApiError(context.getNode(), error as JsonObject);
  }
  if (!response || typeof response !== "object" || Array.isArray(response))
    throw new NodeOperationError(
      context.getNode(),
      "The service returned an unexpected response",
    );
  const data = object(response);
  if (!data.id && (data.success === false || data.error)) {
    const error = object(data.error);
    throw new NodeApiError(context.getNode(), {
      message: String(error.message ?? "The service rejected this request"),
      code: error.code,
    } as JsonObject);
  }
  return data;
}
export function output(
  context: IExecuteFunctions,
  data: IDataObject[],
  index: number,
): INodeExecutionData[] {
  return context.helpers.constructExecutionMetaData(
    context.helpers.returnJsonArray(data),
    { itemData: { item: index } },
  );
}
export function failure(
  context: IExecuteFunctions,
  error: unknown,
  index: number,
): INodeExecutionData {
  const message = error instanceof Error ? error.message : String(error);
  if (context.continueOnFail())
    return { json: { error: message }, pairedItem: { item: index } };
  if (error instanceof NodeApiError || error instanceof NodeOperationError)
    throw error;
  throw new NodeOperationError(context.getNode(), message, {
    itemIndex: index,
  });
}
