# Nearby

A location-aware audio guide that runs entirely in the browser.

- Finds interesting places around you (Wikipedia, OpenStreetMap) within an adjustable radius.
- Turns a Wikipedia article into a short story with a language model that is downloaded once and runs on the CPU of your device (WebAssembly, no WebGPU needed).
- If the article is in another language, it is first translated by [MinT](https://www.mediawiki.org/wiki/MinT), a free Wikimedia service.
- Reads the story aloud with the system voice.
- Interface and stories in English, Ukrainian, Russian and Spanish.

No server, no API keys, no build step. Serve the folder over HTTPS (for example with GitHub Pages).

## Files

| File | Purpose |
| --- | --- |
| `app.js` | UI, data sources, player |
| `ai.js` | Model download and text generation |
| `locales.js` | All translated strings |
| `sw.js` | Offline shell, cross-origin isolation headers for multi-threading |
| `vendor/wllama/` | [wllama](https://github.com/ngxson/wllama) 4.1.0 (llama.cpp for the browser), MIT |

Place data: Wikipedia contributors (CC BY-SA 4.0) and OpenStreetMap contributors (ODbL).

The model file (Gemma 3 1B, about 0.7 GB) is downloaded from Hugging Face and is covered by the [Gemma Terms of Use](https://ai.google.dev/gemma/terms).
