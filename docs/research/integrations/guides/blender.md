# Blender setup

Koda uses the community project MCP for Blender. It is not made by Blender.

1. In a terminal, run `uvx mcp-for-blender@2.7.1 install-addon`. It needs [uv](https://docs.astral.sh/uv/getting-started/installation/).
2. In Blender, open Edit > Preferences > Add-ons and turn on "Interface: MCP for Blender".
3. Keep Blender open and connect in Koda. If it does not answer, press `N` in the 3D view, open the tab "MCP for Blender" and press "Start MCP Server".

Only one program at a time can use the add-on.

[Vendor instructions](https://github.com/ahujasid/blender-mcp) · [Evidence and open checks](../blender.md)

Review the connection methods in order. `none`.

## Permissions to review

- See the scene (read). `get_scene_info`, `look`, `search_assets`
- Import assets (write). `import_asset`
- Change the scene with scripts (write). `execute_blender_code`
- Generate and render online (write). `generate_3d`, `rig_model`, `generate_gaussian_world`, `generate_image`, `generate_video`, `render_cloud`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
