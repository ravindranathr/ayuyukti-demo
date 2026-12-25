# AyuYukti (आयुयुक्ति) — Health Intelligence Demo PWA

**AyuYukti** (*Āyu* = life/health, *Yukti* = reasoned synthesis) is a **standalone, installable, offline-ready Progressive Web App** showcasing an integrated health-intelligence platform powered by **MedGemma**.

It unites:
- **Phone Camera Capture (`📷 Scan / Camera`)** — Live rear-camera shutter (`getUserMedia`) + native mobile camera fallback (`capture="environment"`) to photograph **vital monitor screens**, **blood reports**, **ECG printouts**, and **radiology images / written reports** right from a phone browser
- **Kiosk Vitals** (BP, MAP, HR, SpO₂, Temp, RR, BMI)
- **Blood Report** (manual entry & smart text extraction with automatic reference-range flagging)
- **12-Lead ECG** (interactive strip viewer, PR/QRS/QTc intervals, ST-segment status, interpretation & upload)
- **Radiology Images + Written Reports** (X-Ray, Ultrasound, CT, and MRI scans paired with *Findings* and *Impression* text)
- **AyuYukti AI Synthesis** (simulated cross-modal MedGemma reasoning + live **MedGemma 2 E4B WebGPU** mode + longitudinal trend charts)
- **AyuYukti AI Chat (`💬 Ask AI`)** — Context-aware clinical Q&A over the active patient's kiosk vitals, blood tests, ECG, radiology images/reports, trends, and allergies, with suggested prompt chips, persistent per-patient history, optional voice input, and live streaming from MedGemma 2 E4B
- **Exportable Summary Reports** (Printable HTML/PDF, Markdown, and JSON)

> **Disclaimer:** By default this PWA runs a **simulated** MedGemma workflow using synthetic patient data for customer demonstration purposes. When you load MedGemma 2 E4B via WebGPU, outputs remain preliminary and are **not** medical advice or a diagnostic tool.

---

## Live MedGemma 2 E4B (In-Browser WebGPU)

AyuYukti integrates [`@litert-lm/core`](https://developers.google.com/edge/litert-lm/js) (LiteRT-LM WebGPU) so you can run **MedGemma 2 E4B** directly in the browser with no backend server (`medgemma-engine.js`).

Click **Configure MedGemma (WebGPU)** in the sidebar (or **MedGemma** in the top header) to choose a model source:

1. **Local `.litertlm` File (100% offline, recommended for demos):**
   - Accept the HAI-DEF Terms of Use and download `medgemma-2-e4b-it.litertlm` (~4.69 GB) from [litert-community/medgemma-2-e4b-it-litert-lm](https://huggingface.co/litert-community/medgemma-2-e4b-it-litert-lm).
   - Select the file inside the modal — weights stay strictly in browser memory.
2. **Hugging Face Hub (`hf://` URI):**
   - Accept the HAI-DEF Terms of Use on [litert-community/medgemma-2-e4b-it-litert-lm](https://huggingface.co/litert-community/medgemma-2-e4b-it-litert-lm).
   - Paste your own Hugging Face **Read** token in the modal (never committed or stored in `localStorage`; optional `sessionStorage` for the current tab only).

When loaded, **AyuYukti AI Synthesis**, **AI Chat**, and **Scan / Camera (Extract & Analyze)** switch to live on-device MedGemma 2 E4B inference with streaming tokens, optional Vision image attachments, optional reasoning trace (`enable_thinking`), and graceful fallback to simulated mode.

**Hardware notes:** Requires a WebGPU-capable browser (e.g., Chrome/Edge) and ~4–5 GB active RAM (8 GB+ VRAM or 12 GB+ unified RAM recommended).

---

## Publish to GitHub Pages (Mobile Browser Access)

All paths are relative (`./...`), and `.nojekyll` + `.github/workflows/pages.yml` are already configured.

1. Create a new empty **Public** repo on GitHub (e.g., `ayuyukti-demo`).
2. Push this folder:
   ```powershell
   cd C:\Users\Prime\.gemini\antigravity\scratch\medgemma-demo-pwa
   git config user.name "Your Name"
   git config user.email "you@example.com"
   git add .
   git commit -m "Launch AyuYukti demo PWA"
   git remote add origin https://github.com/<USERNAME>/<REPO>.git
   git push -u origin main
   ```
3. In GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Open `https://<USERNAME>.github.io/<REPO>/` on any phone:
   - **Android (Chrome/Edge):** Tap **Install AyuYukti (PWA)** or browser menu → **Install app**.
   - **iPhone/iPad (Safari):** Tap **Share → Add to Home Screen**.

## Local Preview

```powershell
python.exe -m http.server 8080
```
Open **http://localhost:8080**.
