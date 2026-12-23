# Nebula Stremio TV

Say “Play Night of the Living Dead (1968) on my TV” in Nebula. The connector matches the movie with Cinemeta, ranks Torrentio Lite results, and asks Stremio Desktop to cast the selected stream. Keep Stremio Desktop open on the same network as the TV. The Samsung 7 Series in this workspace was discovered through Stremio’s DLNA path.

From the Gemma Harness checkout run:

```powershell
node apps/stremio-tv/connector-config.mjs
```

In Nebula, open **Settings → Connections** and add the `stremio_tv` entry from the generated JSON to your existing `mcpServers` object. Save it and check that the connector reports Connected. Keep the other connector entries. The configuration pins the discovered Samsung name. Change `STREMIO_TV_DEVICE` if the TV is renamed. Remove the setting to allow selection from discovered TVs. The first playback uses Nebula’s normal external-tool approval. If you choose **Always allow** for that tool, later explicit play requests can run without that approval card.

For ranked results inside Stremio itself, run `node apps/stremio-tv/addon.mjs` while you use it and open `stremio://127.0.0.1:11479/manifest.json` with Stremio Desktop. The local add-on provides stream results. The MCP connector handles the AI request and sends the cast instruction. The TV does not need the add-on installed separately to receive a DLNA cast.

Give the release year for remakes. If the TV is missing, turn it on, verify it and the PC are on the same local network, and check the Stremio cast picker. Playback depends on the selected stream’s availability, Stremio’s transcoder, and the TV. `cast_requested` means the request was accepted. The playback status tool reports the latest available receiver state. Only use the connector for streams you have permission to play.

Run `node --test apps/stremio-tv/playback.test.mjs` to verify matching, stream ranking, device selection, and the cast request against test responses. This local project uses the workspace’s installed MCP dependencies.
