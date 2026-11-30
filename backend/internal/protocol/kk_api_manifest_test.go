package protocol

import (
	"context"
	"testing"
)

func TestKKAPIUnifiedVideoManifest(t *testing.T) {
	adapter := officialPackageAdapter(t, "kk-api.yingce-plugin", "kk-api-video")
	request := GenerationRequest{Model: "video-v3", Prompt: "@图片1 follows @视频1", Duration: 30, AspectRatio: "9:16", Resolution: "720p", Images: []MediaReference{{URL: "https://cdn.example/ref.png"}}, Videos: []MediaReference{{URL: "https://cdn.example/ref.mp4"}}, Audios: []MediaReference{{URL: "https://cdn.example/ref.mp3"}}}
	spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: request})
	if err != nil {
		t.Fatal(err)
	}
	body := manifestTestBody(t, spec)
	if spec.Path != "/video/generations" || body["ratio"] != "9:16" || body["duration"] != float64(30) || body["aspect_ratio"] != nil || body["resolution"] != "720p" {
		t.Fatalf("unified video request = %#v %#v", spec, body)
	}
	for _, name := range []string{"images", "videos", "audios"} {
		if len(body[name].([]any)) != 1 {
			t.Fatalf("reference missing: %s", name)
		}
	}
	poll, err := adapter.BuildPoll(context.Background(), PollContext{TaskID: "task-1", Request: request})
	if err != nil || poll.Path != "/video/generations/task-1" {
		t.Fatalf("poll = %#v, %v", poll, err)
	}
	result, err := adapter.ParsePoll(context.Background(), PollContext{}, []byte(`{"data":{"status":"completed","video_url":"https://cdn.example/out.mp4"}}`))
	if err != nil || result.Status != StatusSucceeded || result.Result == nil || len(result.Result.Videos) != 1 {
		t.Fatalf("poll response = %#v, %v", result, err)
	}
}

func TestKKAPIH3WorkflowAndPixels(t *testing.T) {
	adapter := officialPackageAdapter(t, "kk-api.yingce-plugin", "kk-api-minimax-h3")
	for _, item := range []struct {
		resolution, ratio, size, workflow string
		images                            int
	}{
		{"768p", "16:9", "1376x768", "text-to-video", 0},
		{"1080p", "9:16", "1088x1920", "multi-reference", 1},
		{"4K", "9:16", "4K", "cf-multi-reference", 1},
	} {
		request := GenerationRequest{Model: "MiniMax-H3", Prompt: "clip", Duration: 5, AspectRatio: item.ratio, Resolution: item.resolution}
		if item.images > 0 {
			request.Images = []MediaReference{{URL: "https://cdn.example/ref.png"}}
		}
		spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: request})
		if err != nil {
			t.Fatal(err)
		}
		body := manifestTestBody(t, spec)
		if spec.Path != "/videos" || body["size"] != item.size || body["workflow_id"] != item.workflow || body["seconds"] != float64(5) {
			t.Fatalf("H3 request = %#v", body)
		}
		if item.resolution == "4K" && body["aspect_ratio"] != item.ratio {
			t.Fatal("premium H3 ratio missing")
		}
		if item.resolution != "4K" && body["aspect_ratio"] != nil {
			t.Fatal("ordinary H3 emitted aspect_ratio")
		}
	}
	_, err := adapter.BuildCreate(context.Background(), RequestContext{Request: GenerationRequest{Model: "MiniMax-H3", Resolution: "4K"}})
	if err == nil {
		t.Fatal("H3 4K without image accepted")
	}
}

func TestKKAPISeedreamManifest(t *testing.T) {
	adapter := officialPackageAdapter(t, "kk-api.yingce-plugin", "kk-api-seedream")
	spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: GenerationRequest{Model: "Seedream 5.5", Prompt: "cup", AspectRatio: "2560x1440", Images: []MediaReference{{URL: "https://cdn.example/ref.png"}}}})
	if err != nil {
		t.Fatal(err)
	}
	body := manifestTestBody(t, spec)
	if spec.Path != "/v1/images/generations" || body["model"] != "Seedream 5.5" || body["size"] != "2560x1440" || body["response_format"] != "url" || len(body["image"].([]any)) != 1 {
		t.Fatalf("Seedream request = %#v", body)
	}
	result, err := adapter.ParseCreate(context.Background(), []byte(`{"data":[{"url":"https://cdn.example/out.png"}]}`))
	if err != nil || result.Status != StatusSucceeded || result.Result == nil || len(result.Result.Images) != 1 {
		t.Fatalf("Seedream response = %#v, %v", result, err)
	}
}
