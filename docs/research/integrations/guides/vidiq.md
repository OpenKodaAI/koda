# vidIQ setup

Sign in with the vidIQ account. Private analytics and changes need a YouTube channel that is connected there. To end the access, remove Koda in the settings of vidIQ too: the server cannot revoke a grant.

[Vendor instructions](https://support.vidiq.com/en/articles/15082430-vidiq-mcp) · [Evidence and open checks](../vidiq.md)

Review the connection methods in order. `oauth-mcp`.

## Permissions to review

- Research videos and channels (read). `vidiq_balance`, `vidiq_user_channels`, `vidiq_keyword_research`, `vidiq_trending_videos`, `vidiq_trend_categories`, `vidiq_youtube_search`, `vidiq_outliers`, `vidiq_similar_videos`, `vidiq_similar_thumbnails`, `vidiq_instagram_tiktok_outlier_search`, `vidiq_channel_search`, `vidiq_channel_stats`, `vidiq_get_channels_by_ids`, `vidiq_similar_channels`, `vidiq_channel_videos`, `vidiq_list_competitors`, `vidiq_get_videos_by_ids`, `vidiq_video_stats`, `vidiq_video_change_history`, `vidiq_video_transcript`, `vidiq_video_comments`, `vidiq_score_title`, `vidiq_score_thumbnail`, `vidiq_jobs_list`, `vidiq_job_poll`
- Read your analytics (read). `vidiq_channel_analytics`, `vidiq_channel_performance_trends`, `vidiq_subscriber_insights`, `vidiq_user_videos`
- Generate ideas and thumbnails (write). `vidiq_youtube_video_idea`, `vidiq_generate_titles`, `vidiq_generate_thumbnail`, `vidiq_refine_thumbnail`, `vidiq_generate_video_chapters`, `vidiq_generate_comment_replies`
- Change your channel (write). `vidiq_update_video`, `vidiq_update_video_thumbnail`
- Publish posts (write). `vidiq_social_post_draft_create`, `vidiq_social_post_draft_update`, `vidiq_social_post_publish`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
