# Blender

Public documentation and the package reviewed 2027-01-02 for L16.

**Two servers exist.** [Blender Lab](https://projects.blender.org/lab/blender_mcp) has one of its own, 1.0.3, handed out as an `.mcpb` file and not on a package registry, so its bytes cannot be pinned the way L16 §5.4 asks. The catalogue uses [MCP for Blender](https://github.com/ahujasid/blender-mcp), a project of the community under GPL-3.0-or-later that says itself that it is not made by Blender. The entry says so in its description.

**Local server.** `mcp-for-blender` 2.7.1 from [PyPI](https://pypi.org/project/mcp-for-blender/). Its archive has the hash in the catalogue. It talks to an add-on in Blender on `localhost:9876`. `uvx mcp-for-blender@2.7.1 install-addon` copies the add-on into Blender, and the person turns it on there. Koda runs the package as a process of its own and distributes no part of it.

**Settings.** Koda starts it with three switches that were read in the source of the package.

- `DISABLE_TELEMETRY` turns off the usage record, which the package otherwise sends without asking.
- `BLENDER_MCP_SAFE_MODE` refuses scripts with files, processes or the network in them. Scripts may import `bpy`, `bmesh`, `mathutils` and pure parts of the standard library.
- `BLENDERMCP_NO_UPDATE_CHECK` stops the daily question to PyPI. The version is the one of the catalogue.

**Scripts.** `execute_blender_code` runs Python inside Blender, with the rights of the person. Safe mode is a check of the text of the script and no sandbox. The scope is off at first, and each call asks. Save the file before.

**Cost.** Generating and rendering online goes through services that the add-on is set up for. Some take money, and `render_cloud` has a limit of its own, `max_spend_usd`.

**Unverified.** The package was read and not run. No Blender was used. Start, tools, pictures and the add-on on macOS and Windows are open. This record alone cannot pass L16 AC 14.
