package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"yingce/backend/internal/model"
)

const kkAPIModelsURL = "https://docs.kkone.vip/api/models"

type kkAPIModelCatalog struct {
	Success       bool         `json:"success"`
	SchemaVersion string       `json:"schema_version"`
	Data          []kkAPIModel `json:"data"`
}

type kkAPIReferenceLimit struct {
	Min *int `json:"min"`
	Max *int `json:"max"`
}

type kkAPIModel struct {
	Name              string   `json:"model_name"`
	DisplayName       string   `json:"display_name"`
	ModelType         string   `json:"model_type"`
	Ratios            []string `json:"supported_ratios"`
	DefaultRatio      string   `json:"default_ratio"`
	Resolutions       []string `json:"supported_resolutions"`
	DefaultResolution string   `json:"default_resolution"`
	Duration          struct {
		Min     *int `json:"min_seconds"`
		Max     *int `json:"max_seconds"`
		Default *int `json:"default_seconds"`
	} `json:"duration"`
	References struct {
		Images kkAPIReferenceLimit `json:"images"`
		Videos kkAPIReferenceLimit `json:"videos"`
		Audios kkAPIReferenceLimit `json:"audios"`
	} `json:"reference_limits"`
	Modes      map[string]*bool `json:"modes"`
	VideoRules struct {
		MaxTotalSeconds    *int `json:"max_total_reference_seconds"`
		MaxCombinedSeconds *int `json:"max_combined_seconds"`
	} `json:"reference_video_rules"`
	Image struct {
		Protocol     string `json:"protocol"`
		Endpoint     string `json:"generation_endpoint"`
		EditEndpoint string `json:"edit_endpoint"`
		SizeField    string `json:"size_field"`
		Presets      []struct {
			Resolution string `json:"resolution"`
			Ratio      string `json:"ratio"`
			Width      int    `json:"width"`
			Height     int    `json:"height"`
			Size       string `json:"request_size"`
		} `json:"size_presets"`
	} `json:"image_capabilities"`
	Notes string `json:"notes"`
}

func isKKAPIBaseURL(value string) bool {
	parsed, err := url.Parse(strings.TrimSpace(value))
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}
	path := strings.TrimRight(parsed.Path, "/")
	return strings.EqualFold(parsed.Host, "api.kkone.vip") && (path == "" || path == "/v1")
}

func (s *Service) enrichKKAPIModelCatalog(ctx context.Context, catalog []ChannelModelCatalogItem) ([]ChannelModelCatalogItem, error) {
	document, err := fetchKKAPIModelDocument(ctx, doBinary)
	if err != nil {
		return nil, err
	}
	return s.applyKKAPIModelCatalog(catalog, document.Data), nil
}

// KKAPIModelCapabilities reads only public documentation. Availability continues
// to come from the caller's authenticated model list.
func (s *Service) KKAPIModelCapabilities(ctx context.Context, actor *model.User) ([]ChannelModelCatalogItem, error) {
	if actor == nil || strings.TrimSpace(actor.ID) == "" {
		return nil, Unauthorized("请先登录")
	}
	if err := s.RequireFeature(FeatureCustomChannels); err != nil {
		return nil, err
	}
	s.initReadCaches()
	document, err := s.kkAPIDocumentReadCache.Get(ctx, kkAPIModelsURL, func(ctx context.Context) (kkAPIModelCatalog, int, error) {
		document, err := fetchKKAPIModelDocument(ctx, doBinary)
		if err != nil {
			return kkAPIModelCatalog{}, 0, err
		}
		encoded, err := json.Marshal(document)
		return document, len(encoded), err
	})
	if err != nil {
		return nil, err
	}
	catalog := make([]ChannelModelCatalogItem, 0, len(document.Data))
	for _, item := range document.Data {
		if name := strings.TrimSpace(item.Name); name != "" {
			catalog = append(catalog, ChannelModelCatalogItem{ID: name})
		}
	}
	return s.applyKKAPIModelCatalog(catalog, document.Data), nil
}

func fetchKKAPIModelDocument(ctx context.Context, send func(*http.Request) ([]byte, string, error)) (kkAPIModelCatalog, error) {
	// A fresh request to the fixed public document endpoint carries no customer
	// authentication headers, query parameters or provider analytics context.
	requestCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	stop := context.AfterFunc(ctx, cancel)
	defer stop()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, kkAPIModelsURL, nil)
	if err != nil {
		return kkAPIModelCatalog{}, err
	}
	data, _, err := send(request)
	if err != nil {
		return kkAPIModelCatalog{}, NewAppError(http.StatusBadGateway, "KK 模型能力文档暂时无法读取，请稍后重新拉取模型")
	}
	var document kkAPIModelCatalog
	if json.Unmarshal(data, &document) != nil || !document.Success || document.SchemaVersion != "1.0" || len(document.Data) == 0 {
		return kkAPIModelCatalog{}, NewAppError(http.StatusBadGateway, "KK 模型能力文档格式无效，请稍后重新拉取模型")
	}
	return document, nil
}

func (s *Service) applyKKAPIModelCatalog(catalog []ChannelModelCatalogItem, documents []kkAPIModel) []ChannelModelCatalogItem {
	byID := make(map[string]kkAPIModel, len(documents))
	for _, document := range documents {
		byID[strings.ToLower(strings.TrimSpace(document.Name))] = document
	}
	for index := range catalog {
		item := &catalog[index]
		document, found := byID[strings.ToLower(item.ID)]
		if !found {
			item.ConfigurationNotice = "KK 文档尚未收录此模型，请在配置使用中设置"
			continue
		}
		protocol, capability, err := kkAPIModelCapability(document)
		if err != nil {
			item.ConfigurationNotice = "KK 文档的模型能力尚不完整，请在配置使用中设置"
			continue
		}
		if !s.protocolIsSelectable(protocol) {
			item.ConfigurationNotice = "KK 自动配置所需的请求协议未启用，请联系管理员"
			continue
		}
		modelType := "video"
		if capability.Image != nil {
			modelType = "image"
		}
		normalized, err := NormalizeModelCapabilityConfigForModel(modelType, protocol, item.ID, capability, s.protocolRegistry())
		if err != nil {
			item.ConfigurationNotice = "KK 模型能力与当前协议不匹配，请联系管理员"
			continue
		}
		item.DisplayName = document.DisplayName
		item.ModelType = modelType
		item.Protocol, item.CapabilityConfig = protocol, normalized
		item.ConfigurationSource = "kk-api"
	}
	return catalog
}

// These constraints currently appear in the public document's notes.
// Match only the documented phrases, leaving unconfirmed values unspecified.
var kkAPITotalReferences = regexp.MustCompile(`参考图片、视频和音频合计最多\s*(\d+)\s*个`)
var kkAPIPromptLimit = regexp.MustCompile(`提示词最多\s*(\d+)\s*字`)
var kkAPIDiscreteDurations = regexp.MustCompile(`生成时长仅支持\s*([0-9、,，\s]+)\s*秒`)
var kkAPIImageRatio = regexp.MustCompile(`^[1-9][0-9]*:[1-9][0-9]*$`)

func kkAPINoteLimit(pattern *regexp.Regexp, notes string) int {
	match := pattern.FindStringSubmatch(notes)
	if len(match) != 2 {
		return 0
	}
	value, _ := strconv.Atoi(match[1])
	return value
}

func kkAPIInt(value *int) int {
	if value == nil {
		return 0
	}
	return *value
}

func kkAPIDefault(values []string, selected string) string {
	if containsCapabilityString(values, selected) {
		return selected
	}
	if len(values) > 0 {
		return values[0]
	}
	return ""
}

func kkAPIModelCapability(document kkAPIModel) (string, *ModelCapabilityConfig, error) {
	if document.ModelType == "image" {
		return kkAPIImageCapability(document)
	}
	if document.ModelType != "" && document.ModelType != "video" {
		return "", nil, fmt.Errorf("unsupported KK model type")
	}
	protocol := "kk-api-video"
	minSeconds, maxSeconds := kkAPIInt(document.Duration.Min), kkAPIInt(document.Duration.Max)
	if strings.EqualFold(document.Name, "MiniMax-H3") {
		protocol = "kk-api-minimax-h3"
	}
	if minSeconds < 1 || maxSeconds < minSeconds || document.References.Images.Max == nil || document.References.Videos.Max == nil || document.References.Audios.Max == nil {
		return "", nil, fmt.Errorf("incomplete KK video capability")
	}
	profile := &VideoCapabilityConfig{
		Duration: VideoDurationConfig{Selection: "range", Min: minSeconds, Max: maxSeconds, Step: 1, Default: minSeconds},
		Ratios:   document.Ratios, DefaultRatio: kkAPIDefault(document.Ratios, document.DefaultRatio),
		Resolutions: document.Resolutions, DefaultResolution: kkAPIDefault(document.Resolutions, document.DefaultResolution),
		Watermark: VideoBooleanConfig{Supported: protocol == "kk-api-video"},
		References: VideoReferenceConfig{
			PromptMaxChars: DefaultVideoPromptMaxChars,
			MinImages:      kkAPIInt(document.References.Images.Min), MaxImages: kkAPIInt(document.References.Images.Max),
			MaxVideos: kkAPIInt(document.References.Videos.Max), MaxAudios: kkAPIInt(document.References.Audios.Max),
			MaxTotalReferences:       kkAPINoteLimit(kkAPITotalReferences, document.Notes),
			MaxTotalVideoDuration:    kkAPIInt(document.VideoRules.MaxTotalSeconds),
			MaxCombinedVideoDuration: kkAPIInt(document.VideoRules.MaxCombinedSeconds),
		},
	}
	if limit := kkAPINoteLimit(kkAPIPromptLimit, document.Notes); limit > 0 {
		profile.References.PromptMaxChars = limit
	}
	if document.Duration.Default != nil {
		profile.Duration.Default = *document.Duration.Default
	}
	if match := kkAPIDiscreteDurations.FindStringSubmatch(document.Notes); len(match) == 2 {
		var values []int
		fields := strings.NewReplacer("、", " ", ",", " ", "，", " ").Replace(match[1])
		for _, field := range strings.Fields(fields) {
			value, err := strconv.Atoi(field)
			if err != nil || value < minSeconds || value > maxSeconds {
				return "", nil, fmt.Errorf("invalid KK discrete duration")
			}
			values = append(values, value)
		}
		if len(values) == 0 {
			return "", nil, fmt.Errorf("missing KK discrete durations")
		}
		profile.Duration.Selection, profile.Duration.Values = "enum", values
		if !videoDurationAllowed(profile.Duration, profile.Duration.Default) {
			profile.Duration.Default = values[0]
		}
	} else if document.Name == "muse（按秒计费）" {
		return "", nil, fmt.Errorf("missing KK discrete durations")
	}
	if supported := document.Modes["text_to_video"]; supported != nil && *supported {
		profile.Operations = append(profile.Operations, "text_to_video")
	}
	if supported := document.Modes["image_reference"]; supported != nil && *supported && profile.References.MaxImages > 0 {
		profile.Operations = append(profile.Operations, "image_to_video")
	}
	if supported := document.Modes["video_reference"]; supported != nil && *supported && profile.References.MaxVideos > 0 {
		profile.Operations = append(profile.Operations, "reference_to_video")
	}
	if len(profile.Operations) == 0 {
		return "", nil, fmt.Errorf("KK video modes are unconfirmed")
	}
	profile.DefaultOperation = profile.Operations[0]
	return protocol, &ModelCapabilityConfig{Version: 1, Video: profile}, nil
}

func kkAPIImageCapability(document kkAPIModel) (string, *ModelCapabilityConfig, error) {
	imageProtocol := "kk-api-seedream"
	switch {
	case document.Image.Protocol == "gemini" && document.Image.Endpoint == "/v1beta/models/"+url.PathEscape(document.Name)+":generateContent" && document.Image.SizeField == "generationConfig.imageConfig.imageSize":
		imageProtocol = "gemini-image"
	case document.Image.Endpoint == "/v1/images/generations" && document.Image.SizeField == "size":
		if document.Image.EditEndpoint == "/v1/images/edits" {
			imageProtocol = "openai-image"
		} else if document.Image.EditEndpoint != "" {
			return "", nil, fmt.Errorf("unsupported KK image edit endpoint")
		}
	default:
		return "", nil, fmt.Errorf("unsupported KK image protocol")
	}
	if len(document.Image.Presets) == 0 || document.References.Images.Max == nil {
		return "", nil, fmt.Errorf("incomplete KK image capability")
	}
	profile := &ImageCapabilityConfig{
		References:     ImageReferenceConfig{PromptMaxChars: 32000, MaxImages: *document.References.Images.Max},
		Size:           ImageSizeConfig{Parameter: "aspect_ratio"},
		Resolution:     ImageResolutionConfig{Supported: true},
		Quality:        ImageQualityConfig{Default: "auto"},
		ResponseFormat: ParameterSupport{Supported: true, Default: "url"},
		MaxOutputs:     1,
	}
	for _, preset := range document.Image.Presets {
		// The summary lists may be null while the detailed size table is complete.
		// Explicit summary lists still restrict which table entries can be imported.
		if (len(document.Ratios) > 0 && !containsCapabilityString(document.Ratios, preset.Ratio)) || (len(document.Resolutions) > 0 && !containsCapabilityString(document.Resolutions, preset.Resolution)) {
			continue
		}
		tier := strings.ToLower(preset.Resolution)
		pixels := fmt.Sprintf("%dx%d", preset.Width, preset.Height)
		if tier == "" || !kkAPIImageRatio.MatchString(preset.Ratio) || preset.Width <= 0 || preset.Height <= 0 || (imageProtocol != "gemini-image" && preset.Size != pixels) || (imageProtocol == "gemini-image" && preset.Size != strings.ToUpper(tier)) {
			return "", nil, fmt.Errorf("invalid KK image size preset")
		}
		profile.Size.Presets = append(profile.Size.Presets, ImageSizePreset{Tier: tier, Ratio: preset.Ratio, Size: pixels, Width: preset.Width, Height: preset.Height})
		if !containsCapabilityString(profile.Size.Values, preset.Ratio) {
			profile.Size.Values = append(profile.Size.Values, preset.Ratio)
		}
		if !containsCapabilityString(profile.Resolution.Values, tier) {
			profile.Resolution.Values = append(profile.Resolution.Values, tier)
		}
	}
	if len(profile.Size.Presets) == 0 {
		return "", nil, fmt.Errorf("KK image capability has no selectable sizes")
	}
	profile.Size.Default = kkAPIDefault(profile.Size.Values, document.DefaultRatio)
	profile.Resolution.Default = kkAPIDefault(profile.Resolution.Values, strings.ToLower(document.DefaultResolution))
	profile.Size.DefaultTier = profile.Resolution.Default
	return imageProtocol, &ModelCapabilityConfig{Version: 1, Image: profile}, nil
}
