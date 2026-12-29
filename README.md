# Nearby

A location-aware audio guide that runs entirely in the browser.

- Finds interesting places around you (Wikipedia, OpenStreetMap) within an adjustable radius.
- Turns a Wikipedia article into a short story with a language model that is downloaded once and runs on your device (WebGPU).
- Reads the story aloud with the system voice.
- Interface and stories in English, Ukrainian, Russian and Spanish.

No server, no API keys, no build step. Serve the folder over HTTPS (for example with GitHub Pages).

## Files

| File | Purpose |
| --- | --- |
| `app.js` | UI, data sources, player |
| `ai.js`, `ai-worker.js` | Model download and text generation |
| `locales.js` | All translated strings |
| `sw.js` | Offline shell |
| `vendor/web-llm.js` | [WebLLM](https://github.com/mlc-ai/web-llm) 0.2.89, Apache-2.0 |

Place data: Wikipedia contributors (CC BY-SA 4.0) and OpenStreetMap contributors (ODbL).
