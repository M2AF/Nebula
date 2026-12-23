# Local background removal

Nebula reuses its isolated BackgroundRuntime with rembg 2.0.88 and BiRefNet-General-Lite for Assistant jobs (the existing main-image workflow keeps ISNet). rembg is MIT licensed; see REMBG-LICENSE.txt and https://github.com/danielgatis/rembg/tree/v2.0.88. BiRefNet upstream: https://github.com/ZhengPeng7/BiRefNet (MIT, see BIREFNET-LICENSE.txt). The pinned rembg downloader validates BiRefNet Lite with MD5 4fab47adc4ff364be1713e97b7e66334. Weights are downloaded on first use through rembg; no model weights, cloud backend, or API key are bundled.

BackgroundRuntime installs rembg[cpu] into its own user-data venv. image-background.py is Nebula's helper and is copied from the app archive into that runtime. Native Windows AMD DirectML is evaluated in an isolated development probe, not installed into this CPU environment.
