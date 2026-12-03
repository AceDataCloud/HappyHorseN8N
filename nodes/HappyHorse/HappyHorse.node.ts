import { NodeConnectionTypes, NodeOperationError } from "n8n-workflow";
import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
} from "n8n-workflow";
import {
  failure,
  object,
  output,
  request,
  requiredText,
  sameTaskId,
  submissionResult,
  taskIds,
  taskResult,
} from "./helpers";
import { properties } from "./properties";
import { buildRequest } from "./request";
export class HappyHorse implements INodeType {
  description: INodeTypeDescription = {
    displayName: "HappyHorse",
    name: "happyHorse",
    icon: { light: "file:icon.png", dark: "file:icon.dark.png" },
    group: ["transform"],
    version: 1,
    subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
    description:
      "Create and edit HappyHorse videos and retrieve the same task through Ace Data Cloud",
    defaults: { name: "HappyHorse" },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    usableAsTool: true,
    credentials: [{ name: "aceDataHappyHorseApi", required: true }],
    codex: {
      alias: ["happyhorse", "happy horse", "video generation"],
      categories: ["Marketing & Content"],
      resources: {
        primaryDocumentation: [
          {
            url: "https://github.com/AceDataCloud/HappyHorseN8N#use-the-node",
          },
        ],
        credentialDocumentation: [
          {
            url: "https://github.com/AceDataCloud/HappyHorseN8N#credentials",
          },
        ],
      },
    },
    properties,
  };
  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const result: INodeExecutionData[] = [];
    const credential = "aceDataHappyHorseApi";
    for (let index = 0; index < this.getInputData().length; index++) {
      try {
        const resource = this.getNodeParameter("resource", index) as string;
        const operation = this.getNodeParameter("operation", index) as string;
        const simplify = this.getNodeParameter(
          "simplify",
          index,
          true,
        ) as boolean;
        if (resource === "task") {
          let body: IDataObject;
          let requestedIds: string[];
          if (operation === "get") {
            requestedIds = [requiredText(this.getNodeParameter("taskId", index), "Task ID")];
            body = {
              action: "retrieve",
              id: requestedIds[0],
            };
          } else if (operation === "getMany") {
            requestedIds = taskIds(this.getNodeParameter("taskIds", index));
            body = {
              action: "retrieve_batch",
              ids: requestedIds,
            };
          } else
            throw new NodeOperationError(
              this.getNode(),
              "Select a supported task operation",
            );
          const response = await request(
            this,
            credential,
            "/happyhorse/tasks",
            body,
          );
          const records = operation === "getMany" ? response.items : [response];
          if (!Array.isArray(records))
            throw new NodeOperationError(
              this.getNode(),
              "The service returned an unexpected task list",
            );
          const valid = records.map((record) => object(record));
          const seen: string[] = [];
          for (const record of valid) {
            const id = record.id ?? record.task_id;
            if (typeof id !== "string" || !id.trim())
              throw new NodeOperationError(this.getNode(), "The task was not found. Check the task ID and API credential");
            const responseId = object(record.response).task_id;
            const ids = [record.task_id, responseId].filter((value) => value != null);
            if (!requestedIds.some((requested) => sameTaskId(requested, id)) ||
              ids.some((value) => typeof value !== "string" || !sameTaskId(id, value)))
              throw new NodeOperationError(this.getNode(), "The service returned a different task ID");
            if (seen.some((previous) => sameTaskId(previous, id)))
              throw new NodeOperationError(this.getNode(), "The service returned a duplicate task");
            seen.push(id);
          }
          result.push(
            ...output(
              this,
              valid.map((record) => (simplify ? taskResult(record) : record)),
              index,
            ),
          );
          continue;
        }

        if (resource !== "video")
          throw new NodeOperationError(
            this.getNode(),
            "Select a supported resource",
          );
        const spec = buildRequest(this, index);
        const response = await request(
          this,
          credential,
          spec.endpoint,
          spec.body,
          "POST",
          spec.headers,
        );
        const normalized = submissionResult(response);
        result.push(...output(this, [simplify ? normalized : response], index));
      } catch (error) {
        result.push(failure(this, error, index));
      }
    }
    return [result];
  }
}
