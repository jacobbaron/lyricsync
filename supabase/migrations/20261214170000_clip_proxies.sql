-- Small playback copies of clips ("proxies") for the multicam song view, where
-- a phone plays several angles at once and 4K originals are too heavy.
-- Made by Modal `_proxy_worker` (ffmpeg, self-hosted: no third party sees the
-- video): 540p H.264 + AAC, faststart, at
-- projects/{project_id}/clips/{clip_id}/proxy.mp4. Originals are untouched.
alter table clips add column if not exists proxy_r2_key text;
alter table clips add column if not exists proxy_error text;
