# AyuYukti (आयुयुक्ति) — Health Intelligence Demo PWA

**AyuYukti** (*Āyu* = life/health, *Yukti* = reasoned synthesis) is a **standalone, installable, offline-ready Progressive Web App** showcasing an integrated health-intelligence platform powered by **MedGemma**.

It unites:
- **Phone Camera Capture (`📷 Scan / Camera`)** — Live rear-camera shutter (`getUserMedia`) + native mobile camera fallback (`capture="environment"`) to photograph **vital monitor screens**, **blood reports**, **ECG printouts**, and **radiology images / written reports** right from a phone browser
- **Kiosk Vitals** (BP, MAP, HR, SpO₂, Temp, RR, BMI)
- **Blood Report** (manual entry & smart text extraction with automatic reference-range flagging)
- **12-Lead ECG** (interactive strip viewer, PR/QRS/QTc intervals, ST-segment status, interpretation & upload)
- **Radiology Images + Written Reports** (X-Ray, Ultrasound, CT, and MRI scans paired with *Findings* and *Impression* text)
- **AyuYukti AI Synthesis** (simulated cross-modal MedGemma reasoning + longitudinal trend charts)
- **AyuYukti AI Chat (`💬 Ask AI`)** — Context-aware clinical Q&A over the active patient's kiosk vitals, blood tests, ECG, radiology images/reports, trends, and allergies, with suggested prompt chips, persistent per-patient history, and optional voice input
- **Exportable Summary Reports** (Printable HTML/PDF, Markdown, and JSON)

> **Disclaimer:** This PWA runs a **simulated** MedGemma workflow using synthetic patient data for customer demonstration purposes only. It is **not** a medical device or diagnostic tool.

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
cd C:\Users\Prime\.gemini\antigravity\scratch\medgemma-demo-pwa
C:\Users\Prime\AppData\Local\Programs\Python\Python311\python.exe -m http.server 8080
```
Open **http://localhost:8080**.
