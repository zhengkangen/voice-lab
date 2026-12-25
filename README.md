# voice-lab

Test page for a real-time voice assistant: Qwen-Omni-Realtime (Alibaba Model Studio) over WebRTC,
plus a tiny relay for Alibaba Function Compute.

- `index.html` – the test page (GitHub Pages). Measures "finished speaking → hears the answer",
  runs two fake tools (read a list, log an expense) and copies a result summary.
- `relay/` – Function Compute web function (Node.js 20+, no dependencies). Forwards the page's
  offer SDP with the API key from environment variables and returns the answer SDP. Audio does not
  pass through it.
- `test/` – local end-to-end test: page → relay → mock endpoint → fake model in a second browser
  page. No key needed: `python3 test/run_e2e.py`.

No keys, workspace ids or relay addresses are stored in this repo; the page asks for the relay
address and secret once and keeps them on the device.
