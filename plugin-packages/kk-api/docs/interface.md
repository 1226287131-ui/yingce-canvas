# KK API 接口

## 配置

填写 `apiKey`，默认地址为 `https://api.kkone.vip/v1`。后端访问 `https://docs.kkone.vip/api/models` 获取能力时使用独立的匿名请求。

## 请求

- `kk-api-video` 使用 `POST /video/generations` 和 `GET /video/generations/{taskId}`，Base URL 包含 `/v1`。统一字段 `model`、`prompt`、`duration`、`aspectRatio`、`resolution`、`images`、`videos`、`audios`、`watermark` 分别映射到 `model`、`prompt`、`duration`、`ratio`、`resolution`、同名素材数组和 `watermark`。
- `kk-api-minimax-h3` 使用 `POST /videos` 和 `GET /videos/{taskId}`。`duration` 映射到 `seconds`，`resolution` 映射到 `size`，768p/1080p 根据 `aspectRatio` 换算为 H3 像素尺寸。2K/4K 同时发送 `aspect_ratio`。`images`、`videos`、`audios` 分别映射到 `images`、`reference_videos`、`reference_audios`。`workflow_id` 由参考图和分辨率决定。
- `kk-api-seedream` 使用 `POST /v1/images/generations`。`model`、`prompt` 保留原值，`aspectRatio` 提供精确像素 `size`，固定 `n=1`、`response_format=url`。`images` 按官方 Seedream JSON 的 `image` 数组提交。参考图生图的生产兼容性需要真实上游验收。

## 响应

视频兼容根对象和 data 包装中的任务 ID、状态及结果 URL。已完成但尚无 URL 的响应继续查询。失败状态和业务错误向上返回。Seedream 同步读取 `data[].url`，结果由宿主保存为资源。

## 能力同步

保留上游完整模型 ID，只配置用户密钥已返回且文档明确收录的模型。Muse 按秒型号使用 10、20、30、40 秒枚举。普通视频查询路径沿用现有 KK 视频适配器，需在生产验证统一接口的查询路径。文档无法读取时拉取操作返回错误，界面保留当前配置。未收录、能力缺项或协议关闭会返回待配置提示。

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v2",
  "id": "kk-api",
  "name": "KK API 模型协议",
  "version": "1.0.0",
  "author": "影策",
  "description": "按照 KK 接入文档提供统一视频、MiniMax-H3 和 Seedream 请求协议。",
  "runtime": {
    "backend": "declarative"
  },
  "permissions": [
    "generation.run",
    "media.read"
  ],
  "configuration": {
    "fields": [
      {
        "name": "apiKey",
        "type": "secret",
        "label": "API Key",
        "required": true
      }
    ]
  },
  "contributes": {
    "providers": [
      {
        "id": "kk-api-video",
        "label": "KK API 统一视频",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "保持客户模型目录中的完整模型 ID。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "prompt",
            "description": "保留 @图片1、@视频1、@音频1 引用和素材顺序。"
          },
          {
            "name": "duration",
            "type": "integer",
            "mapping": "duration",
            "description": "时长由文档声明的范围或离散值校验。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "mapping": "ratio",
            "description": "文档支持的画幅比例。"
          },
          {
            "name": "resolution",
            "type": "string",
            "mapping": "resolution",
            "description": "文档支持的分辨率。"
          },
          {
            "name": "images",
            "type": "media[]",
            "mapping": "images",
            "description": "按照画布顺序提交可公开访问的素材 URL。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "mapping": "videos",
            "description": "按照画布顺序提交可公开访问的素材 URL。"
          },
          {
            "name": "audios",
            "type": "media[]",
            "mapping": "audios",
            "description": "按照画布顺序提交可公开访问的素材 URL。"
          },
          {
            "name": "watermark",
            "type": "boolean",
            "mapping": "watermark",
            "description": "是否添加水印。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/video/generations",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "prompt": {
              "$ref": "request.prompt"
            },
            "duration": {
              "$ref": "request.duration"
            },
            "ratio": {
              "$omitEmpty": {
                "$ref": "request.aspectRatio"
              }
            },
            "resolution": {
              "$omitEmpty": {
                "$ref": "request.resolution"
              }
            },
            "images": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.images"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "videos": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.videos"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "audios": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.audios"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "watermark": {
              "$ref": "request.watermark"
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/video/generations/{{taskId}}"
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.data.data.task_id"
              },
              {
                "$ref": "response.data.data.taskId"
              },
              {
                "$ref": "response.data.data.id"
              },
              {
                "$ref": "response.data.task_id"
              },
              {
                "$ref": "response.data.taskId"
              },
              {
                "$ref": "response.data.id"
              },
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "response.taskId"
              },
              {
                "$ref": "response.id"
              },
              {
                "$ref": "response.task.id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$if": {
              "condition": {
                "$or": [
                  {
                    "$not": {
                      "$or": [
                        {
                          "$in": [
                            {
                              "$lower": {
                                "$toString": {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.code"
                                    },
                                    "0"
                                  ]
                                }
                              }
                            },
                            [
                              "0",
                              "ok",
                              "success",
                              "succeeded"
                            ]
                          ]
                        },
                        {
                          "$and": [
                            {
                              "$gte": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.code"
                                    },
                                    "0"
                                  ]
                                },
                                200
                              ]
                            },
                            {
                              "$lt": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.code"
                                    },
                                    "0"
                                  ]
                                },
                                300
                              ]
                            }
                          ]
                        }
                      ]
                    }
                  },
                  {
                    "$not": {
                      "$or": [
                        {
                          "$in": [
                            {
                              "$lower": {
                                "$toString": {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.code"
                                    },
                                    "0"
                                  ]
                                }
                              }
                            },
                            [
                              "0",
                              "ok",
                              "success",
                              "succeeded"
                            ]
                          ]
                        },
                        {
                          "$and": [
                            {
                              "$gte": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                200
                              ]
                            },
                            {
                              "$lt": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                300
                              ]
                            }
                          ]
                        }
                      ]
                    }
                  },
                  {
                    "$not": {
                      "$or": [
                        {
                          "$in": [
                            {
                              "$lower": {
                                "$toString": {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.data.code"
                                    },
                                    "0"
                                  ]
                                }
                              }
                            },
                            [
                              "0",
                              "ok",
                              "success",
                              "succeeded"
                            ]
                          ]
                        },
                        {
                          "$and": [
                            {
                              "$gte": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                200
                              ]
                            },
                            {
                              "$lt": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                300
                              ]
                            }
                          ]
                        }
                      ]
                    }
                  },
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "response.error"
                        }
                      },
                      0
                    ]
                  },
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "response.data.error"
                        }
                      },
                      0
                    ]
                  },
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "response.data.data.error"
                        }
                      },
                      0
                    ]
                  }
                ]
              },
              "then": "failed",
              "else": {
                "$if": {
                  "condition": {
                    "$and": [
                      {
                        "$in": [
                          {
                            "$lower": {
                              "$coalesce": [
                                {
                                  "$ref": "response.data.data.status"
                                },
                                {
                                  "$ref": "response.data.status"
                                },
                                {
                                  "$ref": "response.status"
                                },
                                {
                                  "$ref": "response.data.task_status"
                                },
                                {
                                  "$ref": "response.task_status"
                                },
                                {
                                  "$ref": "response.data.state"
                                },
                                {
                                  "$ref": "response.state"
                                },
                                "pending"
                              ]
                            }
                          },
                          [
                            "succeeded",
                            "success",
                            "completed",
                            "complete",
                            "done",
                            "task_status_succeed"
                          ]
                        ]
                      },
                      {
                        "$not": {
                          "$coalesce": [
                            {
                              "$ref": "response.data.data.result_url"
                            },
                            {
                              "$ref": "response.data.data.video_url"
                            },
                            {
                              "$ref": "response.data.data.download_url"
                            },
                            {
                              "$ref": "response.data.data.file_url"
                            },
                            {
                              "$ref": "response.data.result_url"
                            },
                            {
                              "$ref": "response.data.video_url"
                            },
                            {
                              "$ref": "response.data.download_url"
                            },
                            {
                              "$ref": "response.data.file_url"
                            },
                            {
                              "$ref": "response.result_url"
                            },
                            {
                              "$ref": "response.video_url"
                            },
                            {
                              "$ref": "response.download_url"
                            },
                            {
                              "$ref": "response.file_url"
                            },
                            {
                              "$ref": "response.result.result_url"
                            },
                            {
                              "$ref": "response.result.video_url"
                            },
                            {
                              "$ref": "response.result.download_url"
                            },
                            {
                              "$ref": "response.result.file_url"
                            },
                            {
                              "$ref": "response.data.result.result_url"
                            },
                            {
                              "$ref": "response.data.result.video_url"
                            },
                            {
                              "$ref": "response.data.result.download_url"
                            },
                            {
                              "$ref": "response.data.result.file_url"
                            },
                            {
                              "$ref": "response.output.result_url"
                            },
                            {
                              "$ref": "response.output.video_url"
                            },
                            {
                              "$ref": "response.output.download_url"
                            },
                            {
                              "$ref": "response.output.file_url"
                            },
                            {
                              "$ref": "response.data.output.result_url"
                            },
                            {
                              "$ref": "response.data.output.video_url"
                            },
                            {
                              "$ref": "response.data.output.download_url"
                            },
                            {
                              "$ref": "response.data.output.file_url"
                            },
                            {
                              "$ref": "response.task.result_url"
                            },
                            {
                              "$ref": "response.task.video_url"
                            },
                            {
                              "$ref": "response.task.download_url"
                            },
                            {
                              "$ref": "response.task.file_url"
                            },
                            {
                              "$ref": "response.data.data.content.video_url"
                            },
                            {
                              "$ref": "response.data.data.content.url"
                            },
                            {
                              "$ref": "response.data.data.metadata.direct_url"
                            },
                            {
                              "$ref": "response.data.data.metadata.url"
                            },
                            {
                              "$ref": "response.data.data.video.url"
                            },
                            {
                              "$ref": "response.data.data.output.url"
                            },
                            {
                              "$ref": "response.data.data.url"
                            },
                            {
                              "$ref": "response.data.content.video_url"
                            },
                            {
                              "$ref": "response.data.content.url"
                            },
                            {
                              "$ref": "response.data.metadata.direct_url"
                            },
                            {
                              "$ref": "response.data.metadata.url"
                            },
                            {
                              "$ref": "response.data.video.url"
                            },
                            {
                              "$ref": "response.data.output.url"
                            },
                            {
                              "$ref": "response.data.url"
                            },
                            {
                              "$ref": "response.content.video_url"
                            },
                            {
                              "$ref": "response.content.url"
                            },
                            {
                              "$ref": "response.metadata.direct_url"
                            },
                            {
                              "$ref": "response.metadata.url"
                            },
                            {
                              "$ref": "response.video.url"
                            },
                            {
                              "$ref": "response.output.url"
                            },
                            {
                              "$ref": "response.url"
                            }
                          ]
                        }
                      }
                    ]
                  },
                  "then": "pending",
                  "else": {
                    "$lower": {
                      "$coalesce": [
                        {
                          "$ref": "response.data.data.status"
                        },
                        {
                          "$ref": "response.data.status"
                        },
                        {
                          "$ref": "response.status"
                        },
                        {
                          "$ref": "response.data.task_status"
                        },
                        {
                          "$ref": "response.task_status"
                        },
                        {
                          "$ref": "response.data.state"
                        },
                        {
                          "$ref": "response.state"
                        },
                        "pending"
                      ]
                    }
                  }
                }
              }
            }
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.data.error.message"
              },
              {
                "$ref": "response.data.data.error.message"
              },
              {
                "$ref": "response.data.data.message"
              },
              {
                "$ref": "response.data.data.msg"
              },
              {
                "$ref": "response.data.message"
              },
              {
                "$ref": "response.data.msg"
              },
              {
                "$ref": "response.message"
              },
              {
                "$ref": "response.msg"
              },
              {
                "$ref": "response.error"
              },
              {
                "$ref": "response.data.error"
              },
              {
                "$ref": "response.data.data.error"
              }
            ]
          },
          "videos": {
            "$coalesce": [
              {
                "$ref": "response.data.data.result_url"
              },
              {
                "$ref": "response.data.data.video_url"
              },
              {
                "$ref": "response.data.data.download_url"
              },
              {
                "$ref": "response.data.data.file_url"
              },
              {
                "$ref": "response.data.result_url"
              },
              {
                "$ref": "response.data.video_url"
              },
              {
                "$ref": "response.data.download_url"
              },
              {
                "$ref": "response.data.file_url"
              },
              {
                "$ref": "response.result_url"
              },
              {
                "$ref": "response.video_url"
              },
              {
                "$ref": "response.download_url"
              },
              {
                "$ref": "response.file_url"
              },
              {
                "$ref": "response.result.result_url"
              },
              {
                "$ref": "response.result.video_url"
              },
              {
                "$ref": "response.result.download_url"
              },
              {
                "$ref": "response.result.file_url"
              },
              {
                "$ref": "response.data.result.result_url"
              },
              {
                "$ref": "response.data.result.video_url"
              },
              {
                "$ref": "response.data.result.download_url"
              },
              {
                "$ref": "response.data.result.file_url"
              },
              {
                "$ref": "response.output.result_url"
              },
              {
                "$ref": "response.output.video_url"
              },
              {
                "$ref": "response.output.download_url"
              },
              {
                "$ref": "response.output.file_url"
              },
              {
                "$ref": "response.data.output.result_url"
              },
              {
                "$ref": "response.data.output.video_url"
              },
              {
                "$ref": "response.data.output.download_url"
              },
              {
                "$ref": "response.data.output.file_url"
              },
              {
                "$ref": "response.task.result_url"
              },
              {
                "$ref": "response.task.video_url"
              },
              {
                "$ref": "response.task.download_url"
              },
              {
                "$ref": "response.task.file_url"
              },
              {
                "$ref": "response.data.data.content.video_url"
              },
              {
                "$ref": "response.data.data.content.url"
              },
              {
                "$ref": "response.data.data.metadata.direct_url"
              },
              {
                "$ref": "response.data.data.metadata.url"
              },
              {
                "$ref": "response.data.data.video.url"
              },
              {
                "$ref": "response.data.data.output.url"
              },
              {
                "$ref": "response.data.data.url"
              },
              {
                "$ref": "response.data.content.video_url"
              },
              {
                "$ref": "response.data.content.url"
              },
              {
                "$ref": "response.data.metadata.direct_url"
              },
              {
                "$ref": "response.data.metadata.url"
              },
              {
                "$ref": "response.data.video.url"
              },
              {
                "$ref": "response.data.output.url"
              },
              {
                "$ref": "response.data.url"
              },
              {
                "$ref": "response.content.video_url"
              },
              {
                "$ref": "response.content.url"
              },
              {
                "$ref": "response.metadata.direct_url"
              },
              {
                "$ref": "response.metadata.url"
              },
              {
                "$ref": "response.video.url"
              },
              {
                "$ref": "response.output.url"
              },
              {
                "$ref": "response.url"
              }
            ]
          },
          "errorPaths": [
            "error.code",
            "error.message",
            "data.error.code",
            "data.error.message",
            "data.data.error.code",
            "data.data.error.message",
            "error_code",
            "data.error_code"
          ],
          "resultEphemeral": true
        },
        "baseUrl": "https://api.kkone.vip/v1"
      },
      {
        "id": "kk-api-minimax-h3",
        "label": "KK API MiniMax-H3",
        "capabilities": [
          "video"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "上游的完整模型 ID。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "prompt",
            "description": "提示词保留原文。"
          },
          {
            "name": "duration",
            "type": "integer",
            "mapping": "seconds",
            "description": "输出视频时长，单位秒；具体范围由所选型号能力约束。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "mapping": "aspect_ratio",
            "description": "画面比例；H3 普通档位使用对应比例的精确像素。"
          },
          {
            "name": "resolution",
            "type": "string",
            "mapping": "size",
            "description": "输出分辨率；固定档位型号不能切换其他档位。"
          },
          {
            "name": "images",
            "type": "media[]",
            "mapping": "images",
            "description": "按画布顺序传入的参考图片；Grok 使用重复文件字段。"
          },
          {
            "name": "videos",
            "type": "media[]",
            "mapping": "reference_videos",
            "description": "按画布顺序传入的参考视频 URL。"
          },
          {
            "name": "audios",
            "type": "media[]",
            "mapping": "reference_audios",
            "description": "按画布顺序传入的参考音频 URL。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/videos",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "prompt": {
              "$trim": {
                "$ref": "request.prompt"
              }
            },
            "workflow_id": {
              "$if": {
                "condition": {
                  "$eq": [
                    {
                      "$len": {
                        "$ref": "request.images"
                      }
                    },
                    0
                  ]
                },
                "then": "text-to-video",
                "else": {
                  "$if": {
                    "condition": {
                      "$in": [
                        {
                          "$upper": {
                            "$ref": "request.resolution"
                          }
                        },
                        [
                          "2K",
                          "4K"
                        ]
                      ]
                    },
                    "then": "cf-multi-reference",
                    "else": "multi-reference"
                  }
                }
              }
            },
            "seconds": {
              "$ref": "request.duration"
            },
            "size": {
              "$switch": {
                "cases": [
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1:1"
                          ]
                        }
                      ]
                    },
                    "then": "1024x1024"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "1:1"
                          ]
                        }
                      ]
                    },
                    "then": "1440x1440"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "2:3"
                          ]
                        }
                      ]
                    },
                    "then": "832x1248"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "2:3"
                          ]
                        }
                      ]
                    },
                    "then": "1184x1760"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "3:2"
                          ]
                        }
                      ]
                    },
                    "then": "1248x832"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "3:2"
                          ]
                        }
                      ]
                    },
                    "then": "1760x1184"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "3:4"
                          ]
                        }
                      ]
                    },
                    "then": "896x1184"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "3:4"
                          ]
                        }
                      ]
                    },
                    "then": "1248x1664"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "4:3"
                          ]
                        }
                      ]
                    },
                    "then": "1184x896"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "4:3"
                          ]
                        }
                      ]
                    },
                    "then": "1664x1248"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "9:16"
                          ]
                        }
                      ]
                    },
                    "then": "768x1376"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "9:16"
                          ]
                        }
                      ]
                    },
                    "then": "1088x1920"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "16:9"
                          ]
                        }
                      ]
                    },
                    "then": "1376x768"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "16:9"
                          ]
                        }
                      ]
                    },
                    "then": "1920x1088"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "768p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "21:9"
                          ]
                        }
                      ]
                    },
                    "then": "1568x672"
                  },
                  {
                    "when": {
                      "$and": [
                        {
                          "$eq": [
                            {
                              "$lower": {
                                "$ref": "request.resolution"
                              }
                            },
                            "1080p"
                          ]
                        },
                        {
                          "$eq": [
                            {
                              "$ref": "request.aspectRatio"
                            },
                            "21:9"
                          ]
                        }
                      ]
                    },
                    "then": "2208x960"
                  }
                ],
                "default": {
                  "$ref": "request.resolution"
                }
              }
            },
            "aspect_ratio": {
              "$if": {
                "condition": {
                  "$in": [
                    {
                      "$upper": {
                        "$ref": "request.resolution"
                      }
                    },
                    [
                      "2K",
                      "4K"
                    ]
                  ]
                },
                "then": {
                  "$coalesce": [
                    {
                      "$ref": "request.aspectRatio"
                    },
                    "16:9"
                  ]
                },
                "else": null
              }
            },
            "images": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.images"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "reference_videos": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.videos"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            },
            "reference_audios": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.audios"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            }
          }
        },
        "poll": {
          "method": "GET",
          "path": "/videos/{{taskId}}"
        },
        "result": {
          "method": "GET",
          "path": "/videos/{{taskId}}/content",
          "headers": {
            "Accept": "video/mp4"
          }
        },
        "response": {
          "taskId": {
            "$coalesce": [
              {
                "$ref": "response.data.data.task_id"
              },
              {
                "$ref": "response.data.data.taskId"
              },
              {
                "$ref": "response.data.data.id"
              },
              {
                "$ref": "response.data.task_id"
              },
              {
                "$ref": "response.data.taskId"
              },
              {
                "$ref": "response.data.id"
              },
              {
                "$ref": "response.task_id"
              },
              {
                "$ref": "response.taskId"
              },
              {
                "$ref": "response.id"
              },
              {
                "$ref": "response.task.id"
              },
              {
                "$ref": "taskId"
              }
            ]
          },
          "status": {
            "$if": {
              "condition": {
                "$or": [
                  {
                    "$not": {
                      "$or": [
                        {
                          "$in": [
                            {
                              "$lower": {
                                "$toString": {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.code"
                                    },
                                    "0"
                                  ]
                                }
                              }
                            },
                            [
                              "0",
                              "ok",
                              "success",
                              "succeeded"
                            ]
                          ]
                        },
                        {
                          "$and": [
                            {
                              "$gte": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.code"
                                    },
                                    "0"
                                  ]
                                },
                                200
                              ]
                            },
                            {
                              "$lt": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.code"
                                    },
                                    "0"
                                  ]
                                },
                                300
                              ]
                            }
                          ]
                        }
                      ]
                    }
                  },
                  {
                    "$not": {
                      "$or": [
                        {
                          "$in": [
                            {
                              "$lower": {
                                "$toString": {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.code"
                                    },
                                    "0"
                                  ]
                                }
                              }
                            },
                            [
                              "0",
                              "ok",
                              "success",
                              "succeeded"
                            ]
                          ]
                        },
                        {
                          "$and": [
                            {
                              "$gte": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                200
                              ]
                            },
                            {
                              "$lt": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                300
                              ]
                            }
                          ]
                        }
                      ]
                    }
                  },
                  {
                    "$not": {
                      "$or": [
                        {
                          "$in": [
                            {
                              "$lower": {
                                "$toString": {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.data.code"
                                    },
                                    "0"
                                  ]
                                }
                              }
                            },
                            [
                              "0",
                              "ok",
                              "success",
                              "succeeded"
                            ]
                          ]
                        },
                        {
                          "$and": [
                            {
                              "$gte": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                200
                              ]
                            },
                            {
                              "$lt": [
                                {
                                  "$coalesce": [
                                    {
                                      "$ref": "response.data.data.code"
                                    },
                                    "0"
                                  ]
                                },
                                300
                              ]
                            }
                          ]
                        }
                      ]
                    }
                  },
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "response.error"
                        }
                      },
                      0
                    ]
                  },
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "response.data.error"
                        }
                      },
                      0
                    ]
                  },
                  {
                    "$gt": [
                      {
                        "$len": {
                          "$ref": "response.data.data.error"
                        }
                      },
                      0
                    ]
                  }
                ]
              },
              "then": "failed",
              "else": {
                "$lower": {
                  "$coalesce": [
                    {
                      "$ref": "response.data.data.status"
                    },
                    {
                      "$ref": "response.data.status"
                    },
                    {
                      "$ref": "response.status"
                    },
                    {
                      "$ref": "response.data.task_status"
                    },
                    {
                      "$ref": "response.task_status"
                    },
                    {
                      "$ref": "response.data.state"
                    },
                    {
                      "$ref": "response.state"
                    },
                    "pending"
                  ]
                }
              }
            }
          },
          "message": {
            "$coalesce": [
              {
                "$ref": "response.error.message"
              },
              {
                "$ref": "response.data.error.message"
              },
              {
                "$ref": "response.data.data.error.message"
              },
              {
                "$ref": "response.data.data.message"
              },
              {
                "$ref": "response.data.data.msg"
              },
              {
                "$ref": "response.data.message"
              },
              {
                "$ref": "response.data.msg"
              },
              {
                "$ref": "response.message"
              },
              {
                "$ref": "response.msg"
              },
              {
                "$ref": "response.error"
              },
              {
                "$ref": "response.data.error"
              },
              {
                "$ref": "response.data.data.error"
              }
            ]
          },
          "videos": {
            "$coalesce": [
              {
                "$ref": "response.data.data.result_url"
              },
              {
                "$ref": "response.data.data.video_url"
              },
              {
                "$ref": "response.data.data.download_url"
              },
              {
                "$ref": "response.data.data.file_url"
              },
              {
                "$ref": "response.data.result_url"
              },
              {
                "$ref": "response.data.video_url"
              },
              {
                "$ref": "response.data.download_url"
              },
              {
                "$ref": "response.data.file_url"
              },
              {
                "$ref": "response.result_url"
              },
              {
                "$ref": "response.video_url"
              },
              {
                "$ref": "response.download_url"
              },
              {
                "$ref": "response.file_url"
              },
              {
                "$ref": "response.result.result_url"
              },
              {
                "$ref": "response.result.video_url"
              },
              {
                "$ref": "response.result.download_url"
              },
              {
                "$ref": "response.result.file_url"
              },
              {
                "$ref": "response.data.result.result_url"
              },
              {
                "$ref": "response.data.result.video_url"
              },
              {
                "$ref": "response.data.result.download_url"
              },
              {
                "$ref": "response.data.result.file_url"
              },
              {
                "$ref": "response.output.result_url"
              },
              {
                "$ref": "response.output.video_url"
              },
              {
                "$ref": "response.output.download_url"
              },
              {
                "$ref": "response.output.file_url"
              },
              {
                "$ref": "response.data.output.result_url"
              },
              {
                "$ref": "response.data.output.video_url"
              },
              {
                "$ref": "response.data.output.download_url"
              },
              {
                "$ref": "response.data.output.file_url"
              },
              {
                "$ref": "response.task.result_url"
              },
              {
                "$ref": "response.task.video_url"
              },
              {
                "$ref": "response.task.download_url"
              },
              {
                "$ref": "response.task.file_url"
              },
              {
                "$ref": "response.data.data.content.video_url"
              },
              {
                "$ref": "response.data.data.content.url"
              },
              {
                "$ref": "response.data.data.metadata.direct_url"
              },
              {
                "$ref": "response.data.data.metadata.url"
              },
              {
                "$ref": "response.data.data.video.url"
              },
              {
                "$ref": "response.data.data.output.url"
              },
              {
                "$ref": "response.data.data.url"
              },
              {
                "$ref": "response.data.content.video_url"
              },
              {
                "$ref": "response.data.content.url"
              },
              {
                "$ref": "response.data.metadata.direct_url"
              },
              {
                "$ref": "response.data.metadata.url"
              },
              {
                "$ref": "response.data.video.url"
              },
              {
                "$ref": "response.data.output.url"
              },
              {
                "$ref": "response.data.url"
              },
              {
                "$ref": "response.content.video_url"
              },
              {
                "$ref": "response.content.url"
              },
              {
                "$ref": "response.metadata.direct_url"
              },
              {
                "$ref": "response.metadata.url"
              },
              {
                "$ref": "response.video.url"
              },
              {
                "$ref": "response.output.url"
              },
              {
                "$ref": "response.url"
              }
            ]
          },
          "errorPaths": [
            "error.code",
            "error.message",
            "data.error.code",
            "data.error.message",
            "data.data.error.code",
            "data.data.error.message",
            "error_code",
            "data.error_code"
          ],
          "resultEphemeral": true
        },
        "validations": [
          {
            "assert": {
              "$not": {
                "$and": [
                  {
                    "$in": [
                      {
                        "$upper": {
                          "$ref": "request.resolution"
                        }
                      },
                      [
                        "2K",
                        "4K"
                      ]
                    ]
                  },
                  {
                    "$eq": [
                      {
                        "$len": {
                          "$ref": "request.images"
                        }
                      },
                      0
                    ]
                  }
                ]
              }
            },
            "message": "MiniMax H3 的 2K/4K 生成至少需要 1 张参考图。"
          },
          {
            "assert": {
              "$not": {
                "$and": [
                  {
                    "$eq": [
                      {
                        "$len": {
                          "$ref": "request.images"
                        }
                      },
                      0
                    ]
                  },
                  {
                    "$or": [
                      {
                        "$gt": [
                          {
                            "$len": {
                              "$ref": "request.videos"
                            }
                          },
                          0
                        ]
                      },
                      {
                        "$gt": [
                          {
                            "$len": {
                              "$ref": "request.audios"
                            }
                          },
                          0
                        ]
                      }
                    ]
                  }
                ]
              }
            },
            "message": "MiniMax H3 的参考视频或参考音频必须同时携带至少 1 张参考图。"
          }
        ],
        "baseUrl": "https://api.kkone.vip/v1"
      },
      {
        "id": "kk-api-seedream",
        "label": "KK API Seedream",
        "capabilities": [
          "image"
        ],
        "scopes": [
          "admin.system-channel",
          "user.custom-channel",
          "canvas",
          "creation",
          "agent"
        ],
        "baseUrl": "https://api.kkone.vip/v1",
        "requiresPublicMediaUrls": true,
        "auth": {
          "type": "bearer",
          "field": "apiKey"
        },
        "imageParameters": [
          {
            "name": "size",
            "label": "图片尺寸",
            "type": "string",
            "binding": "aspectRatio",
            "encoding": "pixels",
            "pricing": true
          },
          {
            "name": "imageResolution",
            "label": "分辨率",
            "type": "string",
            "binding": "resolution",
            "values": [
              "1k",
              "2k"
            ],
            "default": "2k",
            "pricing": true
          },
          {
            "name": "count",
            "label": "生成数量",
            "type": "integer",
            "binding": "imageCount",
            "min": 1,
            "max": 1,
            "step": 1,
            "default": 1
          }
        ],
        "parameters": [
          {
            "name": "model",
            "type": "string",
            "required": true,
            "mapping": "model",
            "description": "完整模型 ID，保留空格和大小写。"
          },
          {
            "name": "prompt",
            "type": "string",
            "required": true,
            "mapping": "prompt",
            "description": "图片生成或编辑指令。"
          },
          {
            "name": "aspectRatio",
            "type": "string",
            "mapping": "size",
            "description": "由文档尺寸映射换算后的精确 WIDTHxHEIGHT。"
          },
          {
            "name": "images",
            "type": "media[]",
            "mapping": "image",
            "description": "Seedream 官方 JSON image 数组，使用参考图片 URL。"
          }
        ],
        "create": {
          "method": "POST",
          "path": "/v1/images/generations",
          "contentType": "application/json",
          "body": {
            "model": {
              "$ref": "request.model"
            },
            "prompt": {
              "$ref": "request.prompt"
            },
            "size": {
              "$ref": "request.aspectRatio"
            },
            "n": 1,
            "response_format": "url",
            "image": {
              "$omitEmpty": {
                "$map": {
                  "from": {
                    "$sortByOrder": {
                      "$ref": "request.images"
                    }
                  },
                  "as": "media",
                  "in": {
                    "$ref": "media.value"
                  }
                }
              }
            }
          }
        },
        "response": {
          "status": "succeeded",
          "images": {
            "$map": {
              "from": {
                "$ref": "response.data"
              },
              "as": "item",
              "in": {
                "url": {
                  "$omitEmpty": {
                    "$ref": "item.url"
                  }
                },
                "dataUrl": {
                  "$if": {
                    "condition": {
                      "$ref": "item.b64_json"
                    },
                    "then": {
                      "$concat": [
                        "data:image/png;base64,",
                        {
                          "$ref": "item.b64_json"
                        }
                      ]
                    },
                    "else": null
                  }
                }
              }
            }
          },
          "usage": {
            "$ref": "response.usage"
          },
          "errorPaths": [
            "error.code"
          ],
          "messagePaths": [
            "error.message"
          ]
        }
      }
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
