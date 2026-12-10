package handler

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func TestAgentRunRequestBodySize(t *testing.T) {
	router, db, cookie := profileHandlerFixture(t)
	svc := service.New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })
	RegisterAgentRoutes(router.Group("/api"), svc)

	// An empty prompt stops at service validation, before creating any tasks or
	// calling a provider. Its error proves the complete JSON body was decoded.
	models := make([]map[string]any, 128)
	for index := range models {
		models[index] = map[string]any{
			"id": "test-model", "name": "Test model", "capability": "text",
			"config": map[string]any{"apiKey": strings.Repeat("a", (128<<10)-64)},
		}
	}
	catalog, err := json.Marshal(map[string]any{"canvasId": "size-test-canvas", "prompt": "", "customModels": models})
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog) <= 128<<10 || len(catalog) >= agentRunRequestBodyLimit {
		t.Fatalf("catalog size does not exercise admission capacity: %d", len(catalog))
	}
	const promptError = "需要有效画布和 1–16000 个字符的提示词"
	base := `{"canvasId":"size-test-canvas","prompt":""}`
	for _, path := range []string{"/api/agent/runs", "/api/agent/runs/parent/messages"} {
		for _, test := range []struct {
			name, body, message string
			status              int
		}{
			{"full catalog", string(catalog), promptError, http.StatusBadRequest},
			{"exact limit", base + strings.Repeat(" ", agentRunRequestBodyLimit-len(base)), promptError, http.StatusBadRequest},
			{"oversize JSON value", `{"prompt":"` + strings.Repeat("a", agentRunRequestBodyLimit) + `"}`, agentRunRequestTooLargeMessage, http.StatusRequestEntityTooLarge},
			{"oversize trailing whitespace", base + strings.Repeat(" ", agentRunRequestBodyLimit-len(base)+1), agentRunRequestTooLargeMessage, http.StatusRequestEntityTooLarge},
			{"second JSON object", base + `{}`, "请求必须只包含一个 JSON 对象", http.StatusBadRequest},
			{"unknown field", `{"unexpected":true}`, `json: unknown field "unexpected"`, http.StatusBadRequest},
			{"malformed JSON", `{"prompt":`, "unexpected EOF", http.StatusBadRequest},
		} {
			t.Run(path+"/"+test.name, func(t *testing.T) {
				response := profileRequest(router, http.MethodPost, path, test.body, cookie)
				body := decodeFailureEnvelope(t, response)
				if response.Code != test.status || body.Code != test.status || body.Msg != test.message {
					t.Fatalf("status=%d response=%+v", response.Code, body)
				}
			})
		}
	}
}
