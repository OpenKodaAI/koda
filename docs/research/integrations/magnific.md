# Magnific

Public documentation reviewed 2027-01-02 for L16. Magnific is the service that was Freepik's API.

**Remote server.** The [connection guide](https://docs.magnific.com/modelcontextprotocol) gives `https://mcp.magnific.com` as a streamable HTTP server with OAuth. Its public metadata was read on that day. [The resource](https://mcp.magnific.com/.well-known/oauth-protected-resource) names the issuer `https://auth.magnific.com/realms/mcp`, which advertises dynamic registration, client ID metadata documents, S256, the public client method `none` and a revocation endpoint. An unsigned `initialize` was refused.

**Tools.** The names come from the tables of the guide. The catalogue takes a part of them: reading, generating, organizing, and sharing or deleting. Team administration, 3D scenes, flows and the nodes of Spaces are left out. A tool that is in no scope is not offered to an agent.

**Cost.** The guide says that each call costs credits of the plan, and that `simulate_cost` gives the price first. Every generating tool has the class `spend`.

**Unverified.** The guide does not show the shape of the answers. The cards of the chat were written for the usual names of fields (L08 §9.4), so a card may miss facts until an account has been used. No account, grant or generation was used. Disconnect, refresh and the limits of a plan are open. This record alone cannot pass L16 AC 14.
