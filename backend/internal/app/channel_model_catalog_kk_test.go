package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"
)

func kkAPITestDocument(t *testing.T) kkAPIModelCatalog {
	t.Helper()
	data, err := os.ReadFile("testdata/kk_api_models.json")
	if err != nil {
		t.Fatal(err)
	}
	var document kkAPIModelCatalog
	if err := json.Unmarshal(data, &document); err != nil {
		t.Fatal(err)
	}
	return document
}

func TestKKAPIBaseURL(t *testing.T) {
	for _, value := range []string{"https://api.kkone.vip", "https://api.kkone.vip/v1/", "https://API.KKONE.VIP/v1"} {
		if !isKKAPIBaseURL(value) {
			t.Errorf("valid KK URL rejected: %s", value)
		}
	}
	for _, value := range []string{"https://api.kkone.vip.evil.test/v1", "https://other.example/v1", "http://api.kkone.vip/v1", "https://api.kkone.vip/proxy/v1", "https://user@api.kkone.vip/v1", "https://api.kkone.vip/v1?key=secret"} {
		if isKKAPIBaseURL(value) {
			t.Errorf("unrelated URL matched KK: %s", value)
		}
	}
}

func TestKKAPICapabilityRefreshUsesCachedDocumentAndCurrentProtocols(t *testing.T) {
	svc, _ := newFeatureAvailabilityTestService(t)
	svc.pluginRuntime = kkAPITestService(t).pluginRuntime
	svc.initReadCaches()
	document := kkAPITestDocument(t)
	load := func(ctx context.Context) (kkAPIModelCatalog, int, error) {
		return document, 1 << 20, nil
	}
	if _, err := svc.kkAPIDocumentReadCache.Get(context.Background(), kkAPIModelsURL, load); err != nil {
		t.Fatal(err)
	}
	actor := &model.User{ID: "kk-capability-user"}
	first, err := svc.KKAPIModelCapabilities(context.Background(), actor)
	if err != nil || len(first) != len(document.Data) {
		t.Fatalf("capabilities = %d, err = %v", len(first), err)
	}
	for _, item := range first {
		if item.ConfigurationSource != "kk-api" || item.CapabilityConfig == nil {
			t.Fatalf("documented model was not configured: %#v", item)
		}
	}
	// Protocol availability is evaluated on each request, independently of the
	// cached public document and previously returned capability objects.
	registry, err := protocol.NewRegistry()
	if err != nil {
		t.Fatal(err)
	}
	svc.pluginRuntime = &pluginRuntime{registry: registry}
	second, err := svc.KKAPIModelCapabilities(context.Background(), actor)
	if err != nil || len(second) != len(first) {
		t.Fatalf("second capabilities = %d, err = %v", len(second), err)
	}
	if second[0].Protocol != "" || second[0].ConfigurationNotice == "" || first[0].Protocol == "" {
		t.Fatal("cached document reused a previous protocol or capability result")
	}
	svc.pluginRuntime = kkAPITestService(t).pluginRuntime
	svc.kkAPIDocumentReadCache.Clear()
	document.Data = document.Data[:1]
	document.Data[0].DefaultRatio = "9:16"
	if _, err := svc.kkAPIDocumentReadCache.Get(context.Background(), kkAPIModelsURL, load); err != nil {
		t.Fatal(err)
	}
	third, err := svc.KKAPIModelCapabilities(context.Background(), actor)
	if err != nil || len(third) != 1 || third[0].CapabilityConfig.Video == nil || third[0].CapabilityConfig.Video.DefaultRatio != "9:16" {
		t.Fatalf("updated documentation was not applied: %#v, err = %v", third, err)
	}
}

func TestKKAPICapabilityRefreshRequiresUserAndFeature(t *testing.T) {
	svc, _ := newFeatureAvailabilityTestService(t)
	if _, err := svc.KKAPIModelCapabilities(context.Background(), nil); err == nil {
		t.Fatal("anonymous capability request was accepted")
	}
	features := platform.DefaultFeatureAvailability()
	features.CustomChannelsEnabled = false
	if _, err := svc.UpdateFeatureAvailability(&model.User{ID: "kk-admin", Role: model.UserRoleAdmin}, features); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.KKAPIModelCapabilities(context.Background(), &model.User{ID: "kk-user"}); err == nil {
		t.Fatal("disabled personal channels still allowed capability reads")
	}
}

func TestKKAPIAllDocumentedModelsConfigure(t *testing.T) {
	document := kkAPITestDocument(t)
	service := kkAPITestService(t)
	if len(document.Data) != 30 {
		t.Fatalf("documented model count = %d", len(document.Data))
	}
	for _, entry := range document.Data {
		t.Run(entry.Name, func(t *testing.T) {
			catalog := service.applyKKAPIModelCatalog([]ChannelModelCatalogItem{{ID: entry.Name}}, document.Data)
			if len(catalog) != 1 || catalog[0].ConfigurationSource != "kk-api" || catalog[0].CapabilityConfig == nil || catalog[0].Protocol == "" {
				t.Fatalf("automatic configuration missing: %#v", catalog)
			}
			if catalog[0].ID != entry.Name {
				t.Fatal("upstream model ID changed")
			}
		})
	}
	catalog := service.applyKKAPIModelCatalog([]ChannelModelCatalogItem{{ID: "seedream 5.5"}, {ID: "video-v3-other-sku"}}, document.Data)
	if len(catalog) != 2 || catalog[0].ID != "seedream 5.5" || catalog[0].Protocol != "kk-api-seedream" || catalog[1].Protocol != "" || catalog[1].ConfigurationNotice == "" {
		t.Fatalf("available-model intersection or exact SKU matching failed: %#v", catalog)
	}
}

func kkAPITestService(t *testing.T) *Service {
	t.Helper()
	registry, err := protocol.NewRegistry()
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"kk-api", "openai-images", "google-gemini-image"} {
		data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", name+".yingce-plugin"))
		if err != nil {
			t.Fatal(err)
		}
		pkg, err := protocol.ParsePluginPackage(data)
		if err != nil {
			t.Fatal(err)
		}
		adapters, err := protocol.LoadInstalledProviders(pkg.ManifestRaw, nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, adapter := range adapters {
			if err := registry.Register(adapter); err != nil {
				t.Fatal(err)
			}
		}
	}
	return &Service{pluginRuntime: &pluginRuntime{registry: registry}}
}

func TestKKAPIImageDocumentedSizesReachRequests(t *testing.T) {
	service := kkAPITestService(t)
	for _, entry := range kkAPITestDocument(t).Data {
		if entry.ModelType != "image" {
			continue
		}
		t.Run(entry.Name, func(t *testing.T) {
			item := service.applyKKAPIModelCatalog([]ChannelModelCatalogItem{{ID: entry.Name}}, []kkAPIModel{entry})[0]
			if item.CapabilityConfig == nil {
				t.Fatalf("model not configured: %#v", item)
			}
			profile := item.CapabilityConfig.Image
			if len(profile.Size.Presets) != len(entry.Image.Presets) {
				t.Fatalf("documented sizes filtered: %d / %d", len(profile.Size.Presets), len(entry.Image.Presets))
			}
			if strings.HasPrefix(entry.Name, "gpt-image-") && (item.Protocol != "openai-image" || len(profile.Size.Values) != 15 || len(profile.Size.Presets) != 45 || !containsCapabilityString(profile.Resolution.Values, "4k")) {
				t.Fatalf("GPT ratio or 4K capability lost: %#v", profile)
			}
			for _, preset := range profile.Size.Presets {
				config := map[string]any{
					"interfaceType": item.Protocol, "model": entry.Name,
					"baseUrl": "https://api.kkone.vip/v1", "size": preset.Ratio,
					"imageResolution": preset.Tier, "count": "1", "capabilityConfig": item.CapabilityConfig,
				}
				input := map[string]any{"mode": "image", "prompt": "cup", "config": config}
				for attempt := 0; attempt < 2; attempt++ {
					if err := service.ValidateTaskCapability(input); err != nil {
						t.Fatalf("%s/%s admission attempt %d: %v", preset.Tier, preset.Ratio, attempt, err)
					}
				}
				encoded, _ := json.Marshal(input)
				var resolved canvasGenerationInput
				if err := json.Unmarshal(encoded, &resolved); err != nil {
					t.Fatal(err)
				}
				adapter, _ := service.protocolRegistry().Resolve(item.Protocol)
				spec, err := adapter.BuildCreate(context.Background(), protocol.RequestContext{BaseURL: resolved.Config.BaseURL, Request: protocolRequestFromInput(resolved)})
				if err != nil {
					t.Fatal(err)
				}
				bodyBytes, _ := json.Marshal(spec.Body)
				var body map[string]any
				if err := json.Unmarshal(bodyBytes, &body); err != nil {
					t.Fatal(err)
				}
				if item.Protocol == "gemini-image" {
					imageConfig := body["generationConfig"].(map[string]any)["imageConfig"].(map[string]any)
					if imageConfig["aspectRatio"] != preset.Ratio || imageConfig["imageSize"] != strings.ToUpper(preset.Tier) || spec.Path != entry.Image.Endpoint {
						t.Fatalf("Gemini request differs from document: %s %#v", spec.Path, imageConfig)
					}
				} else if body["size"] != preset.Size {
					t.Fatalf("%s/%s expected %s, got %#v", preset.Tier, preset.Ratio, preset.Size, body)
				}
			}
		})
	}
}

func TestKKAPIImageSummaryAndIncompleteTable(t *testing.T) {
	for _, entry := range kkAPITestDocument(t).Data {
		if entry.Name != "gpt-image-2.6-sunburst" {
			continue
		}
		entry.Ratios, entry.Resolutions = []string{"16:9"}, []string{"4K"}
		_, capability, err := kkAPIImageCapability(entry)
		if err != nil || len(capability.Image.Size.Presets) != 1 || capability.Image.Size.Default != "16:9" || capability.Image.Resolution.Default != "4k" {
			t.Fatalf("explicit summary not respected: %#v, %v", capability, err)
		}
		entry.Ratios = []string{"7:5"}
		if _, _, err := kkAPIImageCapability(entry); err == nil {
			t.Fatal("empty selectable table silently became defaults")
		}
		entry.Ratios = nil
		entry.Image.Presets[0].Ratio = "invalid"
		entry.Resolutions = nil
		if _, _, err := kkAPIImageCapability(entry); err == nil {
			t.Fatal("invalid ratio accepted")
		}
		return
	}
	t.Fatal("GPT 2.6 fixture missing")
}

func TestKKAPISpecialVideoCapabilities(t *testing.T) {
	for _, entry := range kkAPITestDocument(t).Data {
		if entry.ModelType == "image" {
			continue
		}
		_, capability, err := kkAPIModelCapability(entry)
		if err != nil {
			t.Fatal(err)
		}
		profile := capability.Video
		if entry.Name == "muse（按秒计费）" {
			if profile.Duration.Selection != "enum" || videoDurationAllowed(profile.Duration, 11) || !videoDurationAllowed(profile.Duration, 40) || profile.References.MaxVideos != 0 {
				t.Fatalf("Muse discrete duration or zero-reference rule lost: %#v", profile)
			}
		}
		if entry.Name == "vidu-720" && (profile.References.MinImages != 1 || containsCapabilityString(profile.Operations, "text_to_video")) {
			t.Fatalf("Vidu image requirement lost: %#v", profile)
		}
		if entry.Name == "video-v3-720P（按条计费）" && (profile.References.MaxTotalReferences != 30 || profile.References.MaxTotalVideoDuration != 15 || profile.References.PromptMaxChars != 15000) {
			t.Fatalf("V3 combined limits lost: %#v", profile)
		}
	}
	var incomplete kkAPIModel
	if err := json.Unmarshal([]byte(`{"model_name":"future-model","duration":{"min_seconds":null,"max_seconds":null}}`), &incomplete); err != nil {
		t.Fatal(err)
	}
	if _, _, err := kkAPIModelCapability(incomplete); err == nil {
		t.Fatal("null capabilities became executable defaults")
	}
}

func TestKKAPICombinedReferenceValidation(t *testing.T) {
	profile := DefaultModelCapabilityConfigForModel("newapi", "custom").Video
	profile.References.MaxImages, profile.References.MaxVideos, profile.References.MaxAudios = 10, 10, 10
	profile.References.MaxTotalReferences, profile.References.MaxTotalVideoDuration = 10, 15
	input := canvasGenerationInput{Prompt: "clip", Config: providerConfig{VideoSeconds: "5"}, ReferenceImages: make([]providerMedia, 9), ReferenceVideos: []providerMedia{{DurationMs: 8000}, {DurationMs: 7000}}}
	if err := validateVideoTask(profile, input); err == nil {
		t.Fatal("combined count accepted")
	}
	input.ReferenceImages = nil
	if err := validateVideoTask(profile, input); err != nil {
		t.Fatalf("valid total duration rejected: %v", err)
	}
	input.ReferenceVideos[1].DurationMs = 7001
	if err := validateVideoTask(profile, input); err == nil {
		t.Fatal("combined duration accepted")
	}
	input.ReferenceVideos[1].DurationMs = 0
	if err := validateVideoTask(profile, input); err == nil {
		t.Fatal("unknown reference duration accepted")
	}
	profile.References.MaxImages = 0
	input.ReferenceVideos = nil
	input.ReferenceImages = make([]providerMedia, 1)
	if err := validateVideoTask(profile, input); err == nil {
		t.Fatal("zero image allowance accepted an image")
	}
}

func TestKKAPISeedreamExactSize(t *testing.T) {
	service := &Service{}
	catalog := service.applyKKAPIModelCatalog([]ChannelModelCatalogItem{{ID: "Seedream 5.5"}}, kkAPITestDocument(t).Data)
	if catalog[0].CapabilityConfig == nil {
		t.Fatalf("Seedream not configured: %#v", catalog)
	}
	profile := catalog[0].CapabilityConfig.Image
	if profile.References.MaxImages != 10 || len(profile.Size.Presets) != 16 {
		t.Fatalf("Seedream capability lost: %#v", profile)
	}
	for _, preset := range profile.Size.Presets {
		t.Run(preset.Tier+"/"+preset.Ratio, func(t *testing.T) {
			input := map[string]any{
				"mode": "image", "prompt": "cup",
				"config": map[string]any{
					"interfaceType": "kk-api-seedream", "model": "Seedream 5.5",
					"baseUrl": "https://api.kkone.vip/v1", "size": preset.Ratio,
					"imageResolution": preset.Tier, "count": "1",
					"capabilityConfig": catalog[0].CapabilityConfig,
				},
			}
			if err := service.ValidateTaskCapability(input); err != nil {
				t.Fatal(err)
			}
			config := input["config"].(map[string]any)
			if config["size"] != preset.Size {
				t.Fatalf("ratio not converted to documented pixels: %#v", config)
			}
			if err := service.ValidateTaskCapability(input); err != nil {
				t.Fatalf("resolved pixel size rejected on retry: %v", err)
			}
		})
	}
}

func TestKKAPIVideoDefaultSelectionAndRecovery(t *testing.T) {
	service := &Service{}
	for _, name := range []string{"MiniMax-H3", "video-v3-480p", "muse（按秒计费）"} {
		t.Run(name, func(t *testing.T) {
			catalog := service.applyKKAPIModelCatalog([]ChannelModelCatalogItem{{ID: name}}, kkAPITestDocument(t).Data)
			capability := catalog[0].CapabilityConfig
			if capability == nil {
				t.Fatal("model not configured")
			}
			profile := capability.Video
			for _, automatic := range []string{"", "auto", "default"} {
				config := map[string]any{
					"interfaceType": catalog[0].Protocol, "model": name,
					"baseUrl": "https://api.kkone.vip/v1", "capabilityConfig": capability,
					"size": automatic, "vquality": automatic, "videoSeconds": automatic,
				}
				input := map[string]any{"mode": "video", "prompt": "clip", "config": config}
				if err := service.ValidateTaskCapability(input); err != nil {
					t.Fatal(err)
				}
				if config["size"] != profile.DefaultRatio || config["vquality"] != profile.DefaultResolution || config["videoSeconds"] != strconv.Itoa(profile.Duration.Default) {
					t.Fatalf("defaults not persisted before admission: %#v", config)
				}
				recovered := canvasGenerationInput{
					Mode: "video", Prompt: "clip",
					Config: providerConfig{InterfaceType: catalog[0].Protocol, Model: name, CapabilityConfig: capability, Size: automatic, VQuality: automatic, VideoSeconds: automatic},
				}
				if err := service.validateResolvedVideoCapability(&recovered); err != nil {
					t.Fatal(err)
				}
				request := protocolRequestFromInput(recovered)
				if request.AspectRatio != config["size"] || request.Resolution != config["vquality"] || request.Duration != profile.Duration.Default {
					t.Fatalf("recovered request differs from admission: %#v", request)
				}
				config["vquality"] = "invalid-resolution"
				if err := service.ValidateTaskCapability(input); err == nil {
					t.Fatal("explicit unsupported resolution accepted")
				}
				config["vquality"], config["size"] = profile.DefaultResolution, "7:5"
				if err := service.ValidateTaskCapability(input); err == nil {
					t.Fatal("explicit unsupported ratio accepted")
				}
			}
		})
	}
}

func TestKKAPIDiscreteDurationsFollowDocument(t *testing.T) {
	for _, entry := range kkAPITestDocument(t).Data {
		if entry.Name != "muse（按秒计费）" {
			continue
		}
		entry.Notes = "生成时长仅支持 10、30 秒。"
		_, capability, err := kkAPIModelCapability(entry)
		if err != nil {
			t.Fatal(err)
		}
		if videoDurationAllowed(capability.Video.Duration, 20) || !videoDurationAllowed(capability.Video.Duration, 30) {
			t.Fatal("discrete values did not follow updated documentation")
		}
		for _, notes := range []string{"", "生成时长仅支持 10、50 秒。"} {
			entry.Notes = notes
			if _, _, err := kkAPIModelCapability(entry); err == nil {
				t.Fatal("unconfirmed or out-of-range discrete durations accepted")
			}
		}
		return
	}
	t.Fatal("Muse fixture missing")
}

func TestKKAPIDocumentRequestIsAnonymousAndBounded(t *testing.T) {
	ctx := withCustomProviderEndpoint(context.Background(), providerConfig{BaseURL: "https://api.kkone.vip/v1", APIKey: "synthetic-private-key"})
	document, err := fetchKKAPIModelDocument(ctx, func(request *http.Request) ([]byte, string, error) {
		if request.URL.String() != kkAPIModelsURL || request.Method != http.MethodGet || len(request.Header) != 0 || request.Context().Value(customProviderEndpointKey{}) != nil {
			t.Fatal("public docs inherited customer connection or authentication")
		}
		deadline, ok := request.Context().Deadline()
		if !ok || time.Until(deadline) > 10*time.Second {
			t.Fatal("docs request lacks a bounded timeout")
		}
		return []byte(`{"success":true,"schema_version":"1.0","data":[{"model_name":"video-v3"}]}`), "application/json", nil
	})
	if err != nil || len(document.Data) != 1 {
		t.Fatalf("document = %#v, err=%v", document, err)
	}
	for _, body := range []string{`{"success":false}`, `{"success":true,"schema_version":"2.0","data":[{}]}`, `not-json`} {
		_, err := fetchKKAPIModelDocument(ctx, func(*http.Request) ([]byte, string, error) { return []byte(body), "", nil })
		if err == nil {
			t.Fatalf("invalid document accepted: %s", body)
		}
	}
	_, err = fetchKKAPIModelDocument(ctx, func(*http.Request) ([]byte, string, error) { return nil, "", errors.New("synthetic-private-key") })
	if err == nil || strings.Contains(err.Error(), "synthetic-private-key") {
		t.Fatal("docs failure exposed a transport secret")
	}
}

func TestKKAPIDisabledProtocolRequiresConfiguration(t *testing.T) {
	registry, err := protocol.NewRegistry()
	if err != nil {
		t.Fatal(err)
	}
	service := &Service{pluginRuntime: &pluginRuntime{registry: registry}}
	catalog := service.applyKKAPIModelCatalog([]ChannelModelCatalogItem{{ID: "video-v3"}}, kkAPITestDocument(t).Data)
	if catalog[0].Protocol != "" || catalog[0].CapabilityConfig != nil || catalog[0].ConfigurationNotice == "" {
		t.Fatalf("missing plugin became executable: %#v", catalog)
	}
}
