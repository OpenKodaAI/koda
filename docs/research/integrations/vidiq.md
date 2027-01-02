# vidIQ

Public documentation reviewed 2027-01-02 for L16.

**Remote server.** The [help article](https://support.vidiq.com/en/articles/15082430-vidiq-mcp) and the [repository](https://github.com/vid-io/vidiq-mcp) give `https://mcp.vidiq.com/mcp` with a sign-in in the browser. Its public metadata was read on that day. The server is its own issuer. It advertises dynamic registration, client ID metadata documents, S256 and the public client method `none`. **It has no revocation endpoint**, so disconnecting deletes the tokens here, and the grant ends in the settings of vidIQ. An unsigned `initialize` was refused.

**Tools.** The names come from the table of the repository. Media production, Instagram and TikTok are left out, except for the search for outliers. Private analytics need a channel that was authorized at vidIQ.

**Cost.** The repository marks the free tools. The others may use credits of vidIQ, and that includes searches, which are in the read scope because they change nothing.

**Publishing.** `vidiq_update_video`, `vidiq_update_video_thumbnail` and `vidiq_social_post_publish` are seen by others at once. They have the class `publish`, are off at first and ask before each call.

**Unverified.** The shape of the answers, so a card may miss facts until an account has been used. No account or grant was used. This record alone cannot pass L16 AC 14.
