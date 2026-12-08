-- Simulation values from docs/engineering/06-video-domain.md §9.2.
-- Verify against each platform's official documentation before enabling its real adapter.
INSERT INTO "platform_presets" (
  "id", "code", "display_name", "max_duration_ms", "max_size_bytes", "aspect_ratios",
  "width", "height", "video_codec", "audio_codec", "video_bitrate", "audio_bitrate",
  "container", "title_max_len", "desc_max_len", "tag_max_count", "updated_at"
) VALUES
  ('00000000-0000-4000-8000-000000000301', 'DOUYIN', '抖音', 3600000, NULL, ARRAY['9:16','16:9'], 1080,1920,'h264','aac',8000,192,'mp4',55,500,10, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000302', 'KUAISHOU', '快手', 57000, NULL, ARRAY['9:16','16:9'],1080,1920,'h264','aac',7000,192,'mp4',55,500,10, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000303', 'CHANNELS', '微信视频号', 1800000, NULL, ARRAY['9:16','1:1','16:9'],1080,1920,'h264','aac',8500,192,'mp4',64,1000,10, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000304', 'BILIBILI', '哔哩哔哩', NULL, NULL, ARRAY['16:9'],1920,1080,'h264','aac',12000,192,'mp4',80,2000,10, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000305', 'XIAOHONGSHU', '小红书', NULL, NULL, ARRAY['9:16','1:1'],1080,1920,'h264','aac',7500,192,'mp4',20,1000,5, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000306', 'YOUTUBE', 'YouTube', NULL, NULL, ARRAY['16:9','9:16'],1920,1080,'h264','aac',10000,192,'mp4',100,5000,15, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
