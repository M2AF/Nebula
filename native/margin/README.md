# Margin embedded in Nebula

This is the complete offline Margin 1.0.0 application from the user's portable Desktop build. `index.html`, `standalone-main.cjs` and `package.json` are preserved from its app archive. The embedded app reuses Nebula's Electron runtime; it does not launch or depend on the temporary portable extraction folder.

Source archive SHA256: `6CF5E3C6A9AB8D9FD2052401D057FF8A6F2EC2417F5FA235DD5133C2009019AB`.
Original index.html SHA256: `B7E48E7BEA9876AC9EFBF6842AE96A856F6492979CC2A89AE087C21136339350`.

The original HTML includes its complete marked and DOMPurify libraries with license notices. Nebula adds its integration at serve time through `margin-protocol.mjs`, `margin-embedded.js`, and `margin-scroll.js`. File selection and Save As use validated native host operations. The original light/dark control is hidden in embedded mode and Nebula's custom theme is supplied by `margin-theme.mjs`.

`mark.png` and `wordmark.png` are the user's original December 6 logos, copied unchanged. CSS uses the transparent mark as a theme-colored mask without modifying the source pixels.
